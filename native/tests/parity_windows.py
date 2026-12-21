"""Windows 96 DPI parity run. Requires FFmpeg, Pillow and pywin32.

Run from native with a new output path. Disable both discovery providers
in a fresh, empty profile before importing any synthetic metadata.
"""
import argparse
import ctypes
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
import time

from PIL import Image, ImageChops
import win32api
import win32con as wc
import win32gui as gui
import win32ui

from window_smoke import click, main_window, wait_for, windows


def capture(hwnd, path):
    _, _, w, h = gui.GetClientRect(hwnd)
    dc = gui.GetWindowDC(hwnd)
    source = win32ui.CreateDCFromHandle(dc)
    target = source.CreateCompatibleDC()
    bitmap = win32ui.CreateBitmap()
    try:
        bitmap.CreateCompatibleBitmap(source, w, h)
        target.SelectObject(bitmap)
        if not ctypes.windll.user32.PrintWindow(hwnd, target.GetSafeHdc(), 3):
            raise ctypes.WinError()
        image = Image.frombuffer("RGB", (w, h), bitmap.GetBitmapBits(True), "raw", "BGRX", 0, 1)
        assert image.getbbox(), path
        if path.stem.endswith("-library"):
            # Unicode chevrons can disappear with the system font fallback.
            region = image.crop((w - 78, h - 60, w - 55, h - 36))
            assert max(channel[1] for channel in region.getextrema()) > 85, path
        image.save(path)
    finally:
        target.DeleteDC()
        gui.DeleteObject(bitmap.GetHandle())
        source.DeleteDC()
        gui.ReleaseDC(hwnd, dc)


def select_file(pid, path):
    def dialog():
        return next((hw for hw in windows(pid) if gui.GetClassName(hw) == "#32770"), None)

    picker = wait_for(dialog)
    edits = []

    def collect(child, _):
        if gui.GetClassName(child) == "Edit" and gui.GetDlgCtrlID(child) == 1148:
            edits.append(child)

    gui.EnumChildWindows(picker, collect, None)
    assert len(edits) == 1
    gui.SendMessage(edits[0], wc.WM_SETTEXT, 0, str(path))
    gui.PostMessage(picker, wc.WM_COMMAND, 1, 0)
    wait_for(lambda: not gui.IsWindow(picker))


def run(proc, folder):
    hwnd = wait_for(lambda: main_window(proc.pid), 20)
    assert ctypes.windll.user32.GetDpiForWindow(hwnd) == 96
    db = folder / "com.gmusic.native.preview" / "native.sqlite3"

    def rows(sql):
        conn = sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)
        try:
            return conn.execute(sql).fetchall()
        finally:
            conn.close()

    def prefs():
        return {key: json.loads(value) for key, value in rows("SELECT name,payload_json FROM prefs")}

    def resize(w, h):
        # Avoid the exclusive screen-sized presentation path on 1366x768 panels.
        gui.SetWindowPos(hwnd, 0, 12, 12, w, h, wc.SWP_NOACTIVATE)
        # The client rect changes before the GL swap chain presents its new
        # dimensions. Wait for the rightmost title-bar glyph at the new edge.
        def presented():
            if gui.GetClientRect(hwnd)[2:] != (w, h):
                return False
            capture(hwnd, folder / "resize.png")
            with Image.open(folder / "resize.png") as frame:
                return frame.crop((w - 25, 10, w - 11, 25)).convert("L").getextrema()[1] > 85

        time.sleep(.65)
        wait_for(presented, 12)

    def shot(name):
        time.sleep(.55)
        path = folder / (name + ".png")
        if name.endswith("-queue"):
            # Verify actual presentation of the raised drawer, including the
            # empty area below a short queue, after the opening animation.
            def drawer_visible():
                capture(hwnd, path)
                with Image.open(path) as image:
                    return image.getpixel((image.width - 15, 428)) != image.getpixel((230, 428))

            wait_for(drawer_visible)
        else:
            capture(hwnd, path)
        if name in {"1200-home", "1366-home"}:
            with Image.open(path) as image:
                cx, cy = image.width // 2, image.height - 48
                # Only the transport disc should be bright in this strip.
                strip = image.crop((cx - 40, cy - 3, cx + 40, cy + 3)).convert("L")
                bounds = strip.point(lambda v: 255 if v > 200 else 0).getbbox()
                assert bounds and abs(bounds[0] + bounds[2] - 80) <= 2, (name, bounds)
        print(name, flush=True)

    def tap(x, y, name=None):
        click(hwnd, x, y)
        time.sleep(.25)
        if name:
            shot(name)

    time.sleep(2)
    resize(1200, 680)
    wait_for(lambda: db.exists() and rows("SELECT count(*) FROM tracks") == [(6,)])
    tracks = rows("SELECT title,artist,album,track_number,duration_ms FROM tracks ORDER BY title")
    assert ("Dusk", "River Studio", "", 4) in [row[:4] for row in tracks], tracks
    assert any(row[:2] == ("Blue - Green", "Unknown Artist") for row in tracks)
    (folder / "tracks.json").write_text(json.dumps(tracks), encoding="utf8")
    time.sleep(3)
    tap(80, 203, "import")
    tap(385, 296)
    time.sleep(.8)
    tap(600, 630, "paused")
    tap(130, 630)
    tap(1125, 65, "empty-lyrics")
    tap(674, 639)
    select_file(proc.pid, folder / "fixture.lrc")
    wait_for(lambda: rows("SELECT count(*) FROM lyrics") == [(1,)])
    time.sleep(4.5)
    tap(163, 552, "timed-lyrics")
    # A paused timed lyric must resume following after a manual scroll.
    # Measure the bright active line independently of the hover background.
    gui.PostMessage(hwnd, wc.WM_MOUSEMOVE, 0, 685 + (280 << 16))
    shot("before-scroll")
    point = gui.ClientToScreen(hwnd, (685, 280))
    gui.PostMessage(hwnd, wc.WM_MOUSEWHEEL, (-360 & 65535) << 16,
                    (point[0] & 65535) | ((point[1] & 65535) << 16))
    shot("manual-scroll")
    time.sleep(2.8)
    shot("resumed-follow")

    # The top fade can make the active text darker than a hovered row.
    # Track the original glyphs instead of whichever row is brightest.
    def lyric_pane(name):
        with Image.open(folder / (name + ".png")) as image:
            return image.crop((530, 106, 990, 540)).convert("L")

    before_frame = lyric_pane("before-scroll")
    mask = before_frame.point(lambda value: 255 if value > 140 else 0)
    box = mask.getbbox()
    assert box, "No active line before scrolling"
    left, before, right, bottom = box
    glyphs = mask.crop(box)

    def active_line_top(name):
        frame = lyric_pane(name)
        background = frame.getpixel((frame.width - 1, 0))
        ink = frame.point(lambda value: 255 if value > background + 32 else 0)

        def difference(y):
            sample = ink.crop((left, y, right, y + glyphs.height))
            return ImageChops.difference(glyphs, sample).histogram()[255]

        score, top = min((difference(y), y) for y in range(frame.height - glyphs.height + 1))
        assert score < glyphs.histogram()[255] * 0.25, (name, score)
        return top

    moved = active_line_top("manual-scroll")
    resumed = active_line_top("resumed-follow")
    assert moved < before - 70 and abs(resumed - before) <= 2, (before, moved, resumed)

    # The confirmation must not intercept a second offset adjustment.
    tap(1007, 639)
    wait_for(lambda: rows("SELECT offset_ms FROM lyrics") == [(500,)])
    tap(870, 639)
    wait_for(lambda: rows("SELECT offset_ms FROM lyrics") == [(0,)])

    # Escape from Lyrics must return to the album stage. The next Escape
    # returns to the library, where the playlist action is available.
    gui.PostMessage(hwnd, wc.WM_KEYDOWN, wc.VK_ESCAPE, 1)
    gui.PostMessage(hwnd, wc.WM_KEYUP, wc.VK_ESCAPE, 0xc0000001)
    shot("return-to-player")
    with Image.open(folder / "return-to-player.png") as image:
        assert image.crop((1080, 40, 1180, 88)).convert("L").getextrema()[1] > 150
        # Only the album stage centers the bright circular transport here.
        center = image.crop((563, 597, 603, 630)).convert("L")
        assert sum(center.histogram()[200:]) > 700
    tap(40, 65)
    tap(188, 285)
    tap(476, 320)
    for ch in "evening drive":
        key = ord(ch.upper())
        flags = 1 + (win32api.MapVirtualKey(key, 0) << 16)
        gui.PostMessage(hwnd, wc.WM_KEYDOWN, key, flags)
        gui.PostMessage(hwnd, wc.WM_KEYUP, key, flags | 0xc0000000)
        time.sleep(.07)
    shot("create-playlist")
    tap(603, 406)
    wait_for(lambda: rows("SELECT count(*) FROM playlists") == [(1,)])
    time.sleep(4.5)
    for w, h in [(1200, 680), (1366, 768)]:
        resize(w, h)
        for x, y, label in [
            (75, 162, "home"), (75, 203, "library"), (350, 135, "albums"),
            (424, 135, "artists"), (75, 248, "broken"), (75, 331, "liked"),
            (75, 415, "recent"), (75, 455, "settings"), (w-105, 325, "ambient"),
            (w-180, 325, None), (75, 371, "playlist"), (75, 203, "restored-artists"), (272, 135, "songs"),
            (775 if w == 1200 else 893, h-49, "queue"), (245, 385, None), (w-77, h-49, "player"),
            (w-75, 65, "lyrics"), (40, 65, None)
        ]:
            if label == "player":
                bounds = gui.GetWindowRect(hwnd)
            tap(x, y, f"{w}-{label}" if label else None)
            if label == "player":
                # The four-corner dock icon opens Now Playing inside the same window.
                assert gui.GetWindowRect(hwnd) == bounds
                with Image.open(folder / f"{w}-player.png") as frame:
                    close = frame.crop((30, 54, 52, 76)).convert("L")
                    assert close.getextrema()[1] > 150
    resize(1200, 680)
    tap(75, 455)
    for y, label in [(218, "playback"), (257, "lyrics-settings"), (296, "storage")]:
        tap(294, y, label)
    tap(294, 180)
    tap(980, 260, "light")
    tap(1042, 260)
    tap(75, 203)
    tap(966, 184, "sort")
    tap(972, 360, "duration")
    wait_for(lambda: prefs().get("nativeAppearance", {}).get("sort") == "Duration")
    tap(75, 162)
    print("Final preferences", prefs().get("nativeAppearance"), flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("exe", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    folder = args.output.resolve()
    subprocess.run([sys.executable, "-B", Path(__file__).with_name("parity_fixtures.py"), folder], check=True)
    files = sorted((folder / "audio").glob("*.mp3"))
    assert len(files) == 6
    with (folder / "application.log").open("wb") as log:
        # Let the app create its own schema. Only edit the closed test copy.
        with subprocess.Popen([args.exe.resolve(), "--profile", folder], stdout=log, stderr=log) as empty:
            try:
                hwnd = wait_for(lambda: main_window(empty.pid), 20)
                gui.PostMessage(hwnd, wc.WM_CLOSE, 0, 0)
                assert empty.wait(15) == 0
            finally:
                if empty.poll() is None:
                    empty.kill()
        db = folder / "com.gmusic.native.preview" / "native.sqlite3"
        with sqlite3.connect(db.as_uri() + "?mode=rw", uri=True) as conn:
            conn.execute("INSERT OR REPLACE INTO prefs(name,payload_json,updated_at) VALUES (?,?,?)",
                         ("nativeAppearance", json.dumps(dict(autoLyrics=False, autoArt=False,
                                                              startupAnimation=False)), 0))
        conn.close()
        proc = subprocess.Popen([args.exe.resolve(), "--profile", folder, *files], stdout=log, stderr=log)
        try:
            run(proc, folder)
        finally:
            if proc.poll() is None:
                hwnd = main_window(proc.pid)
                if hwnd:
                    gui.PostMessage(hwnd, wc.WM_CLOSE, 0, 0)
                try:
                    proc.wait(10)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait()
                    raise
            assert proc.returncode == 0, proc.returncode


if __name__ == "__main__":
    main()
