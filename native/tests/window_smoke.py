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


def smoke(binary):
    with tempfile.TemporaryDirectory(prefix="gmusic-smoke-") as root:
        song = Path(root) / "Native smoke.wav"
        with wave.open(str(song), "wb") as audio:
            audio.setparams((1, 2, 44100, 0, "NONE", "NONE"))
            audio.writeframes(bytes(88200))
        process = subprocess.Popen([binary, "--profile", root, song])
        hwnd = None
        try:
            hwnd = wait_for(lambda: main_window(process.pid))
            time.sleep(.6)
            check_placement(hwnd)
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
        assert (Path(root) / "com.gmusic.native.preview" / "native.sqlite3").is_file()


if __name__ == "__main__":
    smoke(Path(sys.argv[1]).resolve())
