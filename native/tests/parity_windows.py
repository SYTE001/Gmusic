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
                # Center the disc in the dock between the 76px rail and 6px gutter.
                cx = (76 + image.width - 6) // 2
                # The seek row sits below the transport in the floating dock.
                cy = image.height - (59 if image.height < 720 else 65)
                strip = image.crop((cx - 26, cy - 3, cx + 26, cy + 3)).convert("L")
                bounds = strip.point(lambda v: 255 if v > 140 else 0).getbbox()
                assert bounds and bounds[2] - bounds[0] >= 36, (name, bounds)
                assert abs(bounds[0] + bounds[2] - 52) <= 2, (name, bounds)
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
    tap(38, 179, "import")
    tap(385, 245)
    time.sleep(.8)
    tap(635, 629, "paused")
    tap(130, 630)
    tap(1125, 65, "empty-lyrics")
    tap(1165, 65, "lyrics-options")
    tap(423, 149)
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
    tap(1165, 65, "offset-options")
    tap(787, 195)
    wait_for(lambda: rows("SELECT offset_ms FROM lyrics") == [(500,)])
    tap(620, 195)
    wait_for(lambda: rows("SELECT offset_ms FROM lyrics") == [(0,)])

    tap(270, 325)  # Dismiss Track options.

    # Escape from Lyrics must return to the album stage. The next Escape
    # returns to the library, where the playlist action is available.
    gui.PostMessage(hwnd, wc.WM_KEYDOWN, wc.VK_ESCAPE, 1)
    gui.PostMessage(hwnd, wc.WM_KEYUP, wc.VK_ESCAPE, 0xc0000001)
    shot("return-to-player")
    with Image.open(folder / "return-to-player.png") as image:
        assert image.crop((1080, 40, 1180, 88)).convert("L").getextrema()[1] > 150
        # Only the album stage centers the bright circular transport here.
        center = image.crop((580, 605, 620, 638)).convert("L")
        assert sum(center.histogram()[200:]) > 700
    tap(40, 65)
    tap(38, 328)
    tap(500, 325)
    for ch in "evening drive":
        key = ord(ch.upper())
        flags = 1 + (win32api.MapVirtualKey(key, 0) << 16)
        gui.PostMessage(hwnd, wc.WM_KEYDOWN, key, flags)
        gui.PostMessage(hwnd, wc.WM_KEYUP, key, flags | 0xc0000000)
        time.sleep(.07)
    shot("create-playlist")
    # An earlier lyric offset toast must not enter this unrelated dialog
    # and push the Create button down by a message row.
    with Image.open(folder / "create-playlist.png") as frame:
        create = frame.crop((722, 387, 778, 406)).convert("L")
        assert sum(create.histogram()[200:]) > 500, "Create action moved"
    tap(748, 397)
    wait_for(lambda: rows("SELECT count(*) FROM playlists") == [(1,)])
    time.sleep(4.5)
    for w, h in [(1200, 680), (1366, 768)]:
        resize(w, h)
        dy = 6 if h >= 720 else 0
        for x, y, label in [
            (38, 79, "home"), (38, 179, "library"), (210, 127+dy, "albums"),
            (285, 127+dy, "artists"), (38, h-134, "broken"), (38, 282, "liked"),
            (38, h-87, "recent"), (38, 218, "settings"), (148, 328+dy, "diagnostics"),
            (405, 310+dy, "recovery"), (38, 218, None), (148, 128+dy, None), (w-120, 218+dy, "ambient"),
            (w-218, 218+dy, None), (38, 328, "playlist"), (38, 179, "restored-artists"), (138, 127+dy, "songs"),
            (w-232, h-44, "queue"), (245, 385, None), (w-33, h-44, "player"),
            (w-75, 65, "lyrics"), (w-41, 65, "options"), (260, 325, None), (40, 65, None)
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
    tap(38, 229)
    for y, label in [(168, "playback"), (208, "lyrics-settings"), (248, "storage")]:
        tap(148, y, label)
    tap(148, 128)
    tap(970, 170, "light")
    tap(1036, 170)
    tap(38, 179)
    tap(976, 127, "sort")
    tap(980, 305, "duration")
    wait_for(lambda: prefs().get("nativeAppearance", {}).get("sort") == "Duration")
    tap(38, 79)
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
