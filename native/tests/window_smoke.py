"""Windows-only native smoke. Run against a release binary, never a personal profile."""
import ctypes as c
from ctypes import wintypes as w
from pathlib import Path
import subprocess
import tempfile
import time
import wave
import sys

user = c.windll.user32
user.SetProcessDPIAware()


class Monitor(c.Structure):
    _fields_ = [("size", w.DWORD), ("screen", w.RECT), ("work", w.RECT), ("flags", w.DWORD)]


def windows(pid):
    handles = []

    @c.WINFUNCTYPE(w.BOOL, w.HWND, w.LPARAM)
    def collect(hwnd, _):
        owner = w.DWORD()
        user.GetWindowThreadProcessId(hwnd, c.byref(owner))
        if owner.value == pid and user.IsWindowVisible(hwnd):
            handles.append(hwnd)
        return True

    user.EnumWindows(collect, 0)
    return handles


def bounds(hwnd):
    rect = w.RECT()
    if not user.GetWindowRect(hwnd, c.byref(rect)):
        raise c.WinError()
    return rect.left, rect.top, rect.right, rect.bottom


def wait_for(condition, timeout=8):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        result = condition()
        if result:
            return result
        time.sleep(.05)
    raise TimeoutError(condition.__name__)


def main_window(pid):
    # Exclude the 16x16 platform helper window.
    for hwnd in windows(pid):
        left, _, right, _ = bounds(hwnd)
        if right - left >= 500:
            return hwnd


def check_placement(hwnd):
    info = Monitor()
    info.size = c.sizeof(info)
    user.MonitorFromWindow.restype = w.HANDLE
    user.GetMonitorInfoW.argtypes = [w.HANDLE, c.POINTER(Monitor)]
    if not user.GetMonitorInfoW(user.MonitorFromWindow(hwnd, 2), c.byref(info)):
        raise c.WinError()
    area = info.work
    x, y, r, b = bounds(hwnd)
    print("Main", (x, y, r, b), "work area", (area.left, area.top, area.right, area.bottom))
    assert area.left <= x < r <= area.right and area.top <= y < b <= area.bottom
    assert abs((x - area.left) - (area.right - r)) <= 1
    assert abs((y - area.top) - (area.bottom - b)) <= 1


def click(hwnd, x, y):
    for message in (512, 513, 514):
        user.PostMessageW(hwnd, message, int(message == 513), x + (y << 16))
    time.sleep(.25)


def region(hwnd):
    gdi = c.windll.gdi32
    gdi.CreateRectRgn.restype = w.HANDLE
    handle = w.HANDLE(gdi.CreateRectRgn(0, 0, 0, 0))
    rect = w.RECT()
    try:
        if not user.GetWindowRgn(hwnd, handle):
            return None
        gdi.GetRgnBox(handle, c.byref(rect))
        return rect.right - rect.left, rect.bottom
    finally:
        gdi.DeleteObject(handle)


def move_pointer(x, y):
    # Moving the cursor directly bypasses the low-level movement events used
    # by the passive strip. Send only a motion event on the virtual desktop.
    left, top, width, height = (user.GetSystemMetrics(i) for i in range(76, 80))
    dx = ((x - left) * 65536 + 32768) // width
    dy = ((y - top) * 65536 + 32768) // height
    user.mouse_event(0x8000 | 0x4000 | 0x0001, dx, dy, 0, 0)


def island_smoke(pid, hwnd):
    # Settings and playback controls at 100 percent scale.
    if user.GetDpiForWindow(hwnd) != 96:
        raise RuntimeError("This interaction fixture requires a 96 DPI display")
    click(hwnd, 70, 470)
    before = user.GetForegroundWindow()
    click(hwnd, 1046, 457)

    def island():
        for other in windows(pid):
            if other != hwnd and region(other):
                return other

    strip = wait_for(island)
    assert before == user.GetForegroundWindow()
    assert user.GetWindowLongW(strip, -20) & 0x08000000
    print("Compact", bounds(strip), region(strip))
    assert region(strip) == (145, 34)
    user.ShowWindow(hwnd, 6)
    wait_for(lambda: region(strip) == (60, 6))
    print("Strip", region(strip))
    assert user.GetWindowLongW(strip, -20) & 0x20  # WS_EX_TRANSPARENT
    saved = w.POINT()
    user.GetCursorPos(c.byref(saved))
    x, y, _, _ = bounds(strip)
    try:
        move_pointer(x + 170, y + 3)
        time.sleep(.06)
        move_pointer(x + 170, y + 145)
        time.sleep(.42)
        assert region(strip) == (60, 6)
        move_pointer(x + 170, y + 3)
        wait_for(lambda: region(strip) == (145, 34), 2)
        wait_for(lambda: region(strip) == (340, 126), 2)
        print("Expanded", region(strip))
        assert not user.GetWindowLongW(strip, -20) & 0x20
        # Exit directly. No extra movement inside the new interactive window.
        move_pointer(x + 170, y + 145)
        wait_for(lambda: region(strip) == (145, 34), 2)
    finally:
        user.SetCursorPos(saved.x, saved.y)
    user.ShowWindow(hwnd, 9)
    click(hwnd, 1046, 457)
    wait_for(lambda: strip not in windows(pid))
    click(hwnd, 1046, 457)
    wait_for(island)


def smoke(binary):
    with tempfile.TemporaryDirectory(prefix="gmusic-smoke-") as root:
        song = Path(root) / "Native smoke.wav"
        with wave.open(str(song), "wb") as audio:
            audio.setparams((1, 2, 44100, 0, "NONE", "NONE"))
            audio.writeframes(bytes(88200))
        args = [binary, "--profile", root, song]
        if "--software" in sys.argv:
            args.append("--software")
        log = Path(root) / "renderer.log"
        with log.open("wb") as stderr:
            process = subprocess.Popen(args, stderr=stderr)
        hwnd = None
        try:
            hwnd = wait_for(lambda: main_window(process.pid))
            time.sleep(.6)
            check_placement(hwnd)
            # Skip the optional branded intro before exercising the shell controls.
            user.PostMessageW(hwnd, 0x100, 0x1B, 0)
            user.PostMessageW(hwnd, 0x101, 0x1B, 0)
            time.sleep(.4)
            if "--island" in sys.argv:
                island_smoke(process.pid, hwnd)
            user.ShowWindow(hwnd, 6)
            wait_for(lambda: user.IsIconic(hwnd))
            user.ShowWindow(hwnd, 9)
            wait_for(lambda: not user.IsIconic(hwnd))
        finally:
            if hwnd and hwnd in windows(process.pid):
                user.PostMessageW(hwnd, 0x10, 0, 0)
            try:
                code = process.wait(8)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()
                raise
            assert code == 0, code
        if "--require-gpu" in sys.argv:
            report = log.read_text(encoding="utf-8", errors="replace")
            assert "Soft Ambient:" in report and "static fallback" not in report, report
            print(report.strip())
        assert (Path(root) / "com.gmusic.native.preview" / "native.sqlite3").is_file()


if __name__ == "__main__":
    smoke(Path(sys.argv[1]).resolve())
