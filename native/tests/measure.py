"""Run at 96 DPI. Test-only dependency psutil. Process WS includes shared pages."""
from contextlib import closing
import sqlite3
import os
import psutil
import statistics
from window_smoke import (Path, sys, subprocess, tempfile, wave, time, wait_for, main_window, user, click, windows, region)

def measure(p, label, seconds=60):
    rss=[]
    samples=[]
    p.cpu_percent()
    for i in range(seconds):
        time.sleep(1)
        samples.append(p.cpu_percent()/os.cpu_count())
        rss.append(p.memory_info().rss/1048576)
    print(label, len(samples), "CPU mean/peak", round(statistics.mean(samples),3), round(max(samples),3), "working set mean/peak MiB", round(statistics.mean(rss),2), round(max(rss),2), flush=True)

with tempfile.TemporaryDirectory(prefix="gmusic-measure-") as root:
    song=Path(root)/"Fixture.wav"
    with wave.open(str(song),"wb") as audio:
        audio.setparams((1,2,44100,0,"NONE","NONE"))
        for i in range(200):
            audio.writeframes(bytes(88200))
    for trial in range(3):
        start=time.monotonic()
        process=subprocess.Popen([sys.argv[1],"--profile",root,song])
        hwnd=None
        try:
            hwnd=wait_for(lambda: main_window(process.pid))
            print("Window ms",round((time.monotonic()-start)*1000),flush=True)
            time.sleep(2)
            if trial!=2:
                continue
            p=psutil.Process(process.pid)
            assert user.GetDpiForWindow(hwnd)==96
            measure(p,"idle")
            click(hwnd,70,470)
            click(hwnd,1046,457)
            time.sleep(4)
            island=next(h for h in windows(process.pid) if h!=hwnd and region(h)==(60,6))
            measure(p,"strip")
            assert region(island)==(60,6)
            click(hwnd,1046,457)
            wait_for(lambda: island not in windows(process.pid))
            click(hwnd,70,204)
            click(hwnd,395,240)
            time.sleep(2)
            measure(p,"play requested")
            user.ShowWindow(hwnd,6)
            wait_for(lambda:user.IsIconic(hwnd))
            measure(p,"minimized")
            assert not p.children(recursive=True)
        finally:
            if hwnd and hwnd in windows(process.pid):
                user.PostMessageW(hwnd,16,0,0)
            try:
                assert process.wait(8)==0
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()
                raise

    with closing(sqlite3.connect(Path(root)/"com.gmusic.native.preview"/"native.sqlite3")) as db:
        assert db.execute("SELECT play_count FROM tracks").fetchone()[0] >= 1
        print("Play count",db.execute("SELECT play_count FROM tracks").fetchall())
        print("Checkpoint",db.execute("SELECT json_extract(payload_json,'$.position_ms') FROM prefs WHERE name='native-session'").fetchall())
