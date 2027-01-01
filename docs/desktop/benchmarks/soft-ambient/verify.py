r"""Windows release QA. Run from the repository root using the isolated QA
identifier and test-media WAV fixtures. Requires Python Playwright, Pillow,
psutil and WebView2. Use --system-125 only at physical 125% display scaling.

node --input-type=module -e "import { build } from 'vite'; await build({envDir:false})"
node scripts/build-sw.mjs
$qaConfig = Join-Path $env:TEMP 'gmusic-soft-ambient-qa.json'
'{"identifier":"com.gmusic.ambientqa","build":{"beforeBuildCommand":""}}' | Set-Content -Encoding ascii $qaConfig
npm.cmd run desktop:build -- --ci --no-bundle --target x86_64-pc-windows-msvc --config $qaConfig -- --locked
$qaExe = 'src-tauri/target/x86_64-pc-windows-msvc/release/gmusic.exe'
$qaDir = 'docs/desktop/benchmarks/soft-ambient'
python "$qaDir/verify.py" $qaExe "$env:TEMP/native-100.json" native
python "$qaDir/verify.py" $qaExe "$env:TEMP/native-125.json" native --dpi 1.25
python "$qaDir/verify.py" $qaExe "$env:TEMP/contrast-125.json" contrast --dpi 1.25
python "$qaDir/verify.py" $qaExe "$env:TEMP/performance-final.json" performance
python "$qaDir/verify.py" $qaExe "$env:TEMP/warm-reload.json" warm-reload
"""
import argparse
import base64
import ctypes
import ctypes.wintypes as wt
import hashlib
import io
import json
import os
from pathlib import Path
import platform
import socket
import statistics
import subprocess
import tempfile
import time
from contextlib import contextmanager
from urllib.request import urlopen

import psutil
from PIL import Image
from playwright.sync_api import TimeoutError as PlaywrightTimeoutError, sync_playwright

PRESET = "gm-desktop-appearance-v1"
ACCESS = "com.gmusic.ambientqa"
TITLES = ("Gentle Rise", "Night Signal", "Drift")
ARTISTS = ("Aurora Fields", "Aurora Fields", "Blue Harbor")
USER32 = ctypes.windll.user32
COLORS = {"bright": "#fff9dc", "dark": "#020309", "mono": "#838383", "saturated": "#ff2277"}


def invoke(page, command, args=None):
    return page.evaluate("([cmd, args]) => window.__TAURI_INTERNALS__.invoke(cmd, args)", [command, args or {}])


def wait(page, expression, timeout=8000):
    # Poll through CDP even when animation frames are throttled by Windows.
    deadline = time.monotonic() + timeout / 1000
    while time.monotonic() < deadline:
        if page.evaluate(expression):
            return
        time.sleep(.06)
    raise AssertionError(expression)


def nav(page, path):
    page.evaluate("path => { history.pushState(null, '', path); dispatchEvent(new PopStateEvent('popstate')); }", path)


def find_window(pid):
    matches = []
    @ctypes.WINFUNCTYPE(wt.BOOL, wt.HWND, wt.LPARAM)
    def check(hwnd, _):
        owner = wt.DWORD()
        USER32.GetWindowThreadProcessId(hwnd, ctypes.byref(owner))
        if owner.value == pid and USER32.IsWindowVisible(hwnd) and USER32.GetWindowTextLengthW(hwnd):
            matches.append(hwnd)
        return True
    USER32.EnumWindows(check, 0)
    assert len(matches) == 1, matches
    return matches[0]


@contextmanager
def launch(pw, exe, profile, dpi=1, *, shell_timeout=8000):
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    endpoint = f"http://127.0.0.1:{port}"
    env = {
        **os.environ,
        "WEBVIEW2_USER_DATA_FOLDER": str(profile),
        "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS":
            f"--remote-debugging-port={port} --remote-debugging-address=127.0.0.1 "
            "--mute-audio" + (f" --force-device-scale-factor={dpi}" if dpi else ""),
    }
    start = time.monotonic()
    process = subprocess.Popen([str(exe)], env=env, creationflags=subprocess.CREATE_NO_WINDOW)
    hwnd = None
    try:
        deadline = start + 25
        while time.monotonic() < deadline:
            if process.poll() is not None:
                raise RuntimeError(f"GMusic exited with {process.returncode}")
            try:
                with urlopen(endpoint + "/json/version", timeout=.3) as response:
                    browser_info = json.load(response)
                break
            except OSError:
                time.sleep(.1)
        else:
            raise TimeoutError("WebView2 DevTools did not start")
        browser = pw.chromium.connect_over_cdp(endpoint)
        context = browser.contexts[0]
        page = context.pages[0] if context.pages else context.wait_for_event("page")
        page.set_default_timeout(8000)
        try:
            page.wait_for_selector("#main-content", timeout=shell_timeout)
        except PlaywrightTimeoutError as error:
            raise RuntimeError(f"Shell unavailable at {page.url}. Body: {page.locator('body').inner_text(timeout=1000)[:300]}") from error
        observed = round(1000 * (time.monotonic() - start), 2)
        assert invoke(page, "plugin:app|identifier") == ACCESS, "Use the isolated QA build"
        hwnd = find_window(process.pid)
        yield page, psutil.Process(process.pid), hwnd, observed, browser_info["Browser"]
    finally:
        children = psutil.Process(process.pid).children(recursive=True) if process.poll() is None else []
        if hwnd:
            USER32.PostMessageW(hwnd, 16, 0, 0)  # WM_CLOSE
        if not hwnd and process.poll() is None:
            process.terminate()
        try:
            process.wait(8)
        except subprocess.TimeoutExpired:
            process.terminate()
            process.wait()
        psutil.wait_procs(children, timeout=3)


def artwork(page, index, color):
    buf = io.BytesIO()
    Image.new("RGB", (64, 64), color).save(buf, "PNG")
    # Keep IPC binary conversion in the WebView as used by the persistence bridge.
    data = base64.b64encode(buf.getvalue()).decode()
    page.evaluate("""([trackId, data]) => __TAURI_INTERNALS__.invoke('sqlite_put_artwork',
        {trackId, bytes: Array.from(atob(data), c => c.charCodeAt(0))})""", [f"ambient-qa-{index}", data])


def seed(page):
    tracks = invoke(page, "sqlite_list_tracks")
    assert all(track["id"].startswith("ambient-qa-") for track in tracks), "Unexpected library data"
    paths = sorted(Path("test-media").resolve().glob("*.wav"))
    assert len(paths) == 3, "Run from the GMusic root with the three test-media WAVs"
    ids = [f"ambient-qa-{i}" for i in range(3)]
    invoke(page, "sqlite_put_pref_json", {
        "name": "app", "payload": {"theme": "dark", "autoFetchLyrics": False, "reducedMotion": "on"}
    })
    invoke(page, "sqlite_put_tracks", {"tracks": [{
        "id": ids[i], "title": TITLES[i], "artist": ARTISTS[i], "album": "Window Studies",
        "trackNumber": i + 1, "albumTrackCount": 3, "durationMs": 8000,
        "fileName": path.name, "fileSize": path.stat().st_size, "mimeType": "audio/wav",
        "addedAt": 1700000000000, "lastPlayedAt": None, "playCount": 0, "isLiked": False,
        "availability": "available", "accessMode": "desktop-path", "desktopPath": str(path),
        "fingerprint": ids[i], "metadataFromFilename": False,
    } for i, path in enumerate(paths)]})
    for i, color in enumerate(("#174552", "#9e364e", "#838383")):
        artwork(page, i, color)
        invoke(page, "sqlite_put_lyrics", {"lyrics": {
            "trackId": ids[i], "format": "lrc", "offsetMs": 0, "sourceName": "Studio.lrc",
            "updatedAt": 1700000000000, "skippedLines": 0,
            "lines": [{"timeMs": j * 1500, "text": text, "words": []} for j, text in enumerate(
                ("Morning on the water", "A line of light", "Across the open room", "The quiet returns")
            )],
        }})
    invoke(page, "sqlite_put_playlist", {"playlist": {
        "id": "ambient-qa", "name": "Studio session", "description": "", "trackIds": ids[1::-1],
        "createdAt": 1700000000000, "updatedAt": 1700000000000,
    }})


def preset(page, name):
    nav(page, "/settings")
    choice = page.get_by_role("radio", name=name, exact=True)
    choice.click()
    choice.wait_for()
    assert choice.get_attribute("aria-checked") == "true"
    page.wait_for_selector(".gm-ambient-backdrop", state="attached" if name == "Soft Ambient" else "detached")


def reload(page):
    page.evaluate("sessionStorage.setItem('gmusic:intro-splash-seen', '1')")
    page.reload()
    page.wait_for_selector("#main-content")


def play_button(page, index):
    return page.locator(f'[aria-label="Play {TITLES[index]} by {ARTISTS[index]}"]')


def play(page, index):
    try:
        play_button(page, index).click()
    except Exception as exc:
        raise AssertionError(f"Could not play fixture {index} at {page.url}: {page.locator('body').inner_text()[:650]}") from exc
    page.get_by_role("button", name="Pause", exact=True).first.wait_for()


COLOR = "document.body.style.getPropertyValue('--gm-ambient-color')"


def observe_media(page):
    page.evaluate("""() => {
        const play = HTMLMediaElement.prototype.play;
        HTMLMediaElement.prototype.play = function (...args) {
            window.qaMedia = this;
            return play.apply(this, args);
        };
    }""")


def native(page, hwnd):
    observe_media(page)
    preset(page, "Classic")
    nav(page, "/library")
    play(page, 0)
    wait(page, "window.qaMedia && !qaMedia.paused && qaMedia.currentTime > 0")
    before = page.evaluate("({src: qaMedia.currentSrc, time: qaMedia.currentTime})")
    preset(page, "Soft Ambient")
    after = page.evaluate("({src: qaMedia.currentSrc, time: qaMedia.currentTime, paused: qaMedia.paused})")
    assert after["src"] == before["src"] and after["time"] >= before["time"] and not after["paused"]
    nav(page, "/library")
    wait(page, f"{COLOR}.startsWith('hsl(19')")
    original = page.evaluate(COLOR)
    page.evaluate("""() => {
        window.qaSamples = 0;
        const original = CanvasRenderingContext2D.prototype.getImageData;
        CanvasRenderingContext2D.prototype.getImageData = function(...args) {
            if (args.join(',') === '0,0,32,32') window.qaSamples++;
            return original.apply(this, args);
        };
    }""")
    USER32.ShowWindow(hwnd, 6)  # SW_MINIMIZE
    wait(page, "__TAURI_INTERNALS__.invoke('plugin:window|is_minimized', {label: 'main'})")
    time.sleep(.35)
    samples = page.evaluate("qaSamples")
    for index in (1, 2):
        play_button(page, index).evaluate("button => button.click()")
    wait(page, "document.querySelector('[data-mini-player-mode]')?.textContent.includes('Drift')")
    time.sleep(.7)
    minimized = {"win32": bool(USER32.IsIconic(hwnd)), "documentHidden": page.evaluate("document.hidden"),
                 "samples": page.evaluate("qaSamples") - samples, "color": page.evaluate(COLOR)}
    assert minimized["win32"] and minimized["samples"] == 0 and minimized["color"] == original, minimized
    USER32.ShowWindow(hwnd, 9)  # SW_RESTORE
    wait(page, f"{COLOR} === 'hsl(0, 0%, 16%)'")
    restored = page.evaluate(COLOR)
    assert not USER32.IsIconic(hwnd)
    nav(page, "/playlist/ambient-qa")
    # The playlist uses its first available member's art over the current playing art.
    wait(page, f"parseInt({COLOR}.slice(4)) > 300")
    playlist = page.evaluate(COLOR)
    page.keyboard.press("Control+k")
    palette = page.get_by_role("dialog", name="Command Palette")
    palette.wait_for()
    assert palette.evaluate("element => getComputedStyle(element).backgroundColor") == "rgb(36, 37, 42)"
    page.keyboard.press("Escape")
    palette.wait_for(state="hidden")
    page.keyboard.press("q")
    queue = page.get_by_label("Play queue", exact=True)
    queue.wait_for()
    page.keyboard.press("Escape")
    queue.wait_for(state="hidden")
    USER32.ShowWindow(hwnd, 3)  # SW_MAXIMIZE
    time.sleep(.35)
    assert USER32.IsZoomed(hwnd)
    USER32.ShowWindow(hwnd, 9)
    assert USER32.MoveWindow(hwnd, 10, 10, 480, 720, True)
    wait(page, "innerWidth < 520")
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    narrow = page.evaluate("[innerWidth, innerHeight, devicePixelRatio]")
    nav(page, "/settings")
    for theme in ("Light", "Dark"):
        page.get_by_role("radio", name=theme, exact=True).click()
        wait(page, f"document.documentElement.dataset.theme === '{theme.lower()}'")
        assert page.locator(".gm-ambient-backdrop").count() == 1
    preset(page, "Classic")
    preset(page, "Soft Ambient")
    reload(page)
    wait(page, "document.body.dataset.gmAppearance === 'soft-ambient'")
    return {"minimized": minimized, "restoredColor": restored, "playlistColor": playlist,
            "commandPaletteAndQueueDismissed": True, "narrowViewport": narrow,
            "presetSwitchAudioSeconds": [before["time"], after["time"]]}


def luminance(rgb):
    return sum(weight * (v / 12.92 if v <= .04045 else ((v + .055) / 1.055) ** 2.4)
               for v, weight in zip((c / 255 for c in rgb), (.2126, .7152, .0722)))


def contrast(fg, bg):
    low, high = sorted((luminance(fg), luminance(bg)))
    return (high + .05) / (low + .05)


def contrast_matrix(page):
    result = {}
    for art, color in COLORS.items():
        artwork(page, 0, color)
        nav(page, "/")
        reload(page)
        nav(page, "/library")
        play(page, 0)
        page.get_by_role("button", name="Pause", exact=True).first.click()
        wait(page, f"{COLOR}.startsWith('hsl(')")
        for theme in ("Dark", "Light"):
            nav(page, "/settings")
            page.get_by_role("radio", name=theme, exact=True).click()
            wait(page, f"document.documentElement.dataset.theme === '{theme.lower()}'")
            clear = page.get_by_role("button", name="Clear library", exact=True)
            page.get_by_role("heading", name="Settings", exact=True).hover()
            danger_style = """async button => {
              await new Promise(requestAnimationFrame);
              await Promise.allSettled(button.getAnimations().map(animation => animation.finished));
              const style = getComputedStyle(button);
              const card = button.closest('.bg-surface');
              return {fg: style.color, fill: style.backgroundColor,
                surface: card ? getComputedStyle(card).backgroundColor : null};
            }"""
            normal = clear.evaluate(danger_style)
            clear.hover()
            hovered = clear.evaluate(danger_style)
            data = page.evaluate("""async ([normal, hovered]) => {
              const choice = document.querySelector('[role=radiogroup][aria-label="Desktop appearance"] [aria-checked=true]');
              await new Promise(requestAnimationFrame);
              await Promise.allSettled(choice.getAnimations().map(animation => animation.finished));
              const s = getComputedStyle(document.body), get = k => s.getPropertyValue(k).trim();
              const c = document.createElement('canvas').getContext('2d');
              const rgb = (fg, bg) => {
                c.clearRect(0,0,1,1);
                if (bg) { c.fillStyle = bg; c.fillRect(0,0,1,1); }
                c.fillStyle = '#000'; c.fillStyle = fg; c.fillRect(0,0,1,1);
                return [...c.getImageData(0,0,1,1).data].slice(0,3);
              };
              const cases = {};
              for (const anchor of ['--gm-wash', '--bg']) {
                for (const layer of ['', '--surface', '--surface-raised', '--surface-hover', '--gm-chrome', '--gm-overlay']) {
                  const bottom = layer ? rgb(get(layer), get(anchor)) : rgb(get(anchor));
                  for (const token of ['--text-primary', '--text-secondary', '--text-muted', '--accent', '--danger', '--success']) {
                    cases[[anchor, layer || 'base', token].join('/')] = {
                      fg: rgb(get(token)), bg: bottom, min: token === '--accent' ? 3 : 4.5,
                    };
                  }
                }
                for (const [state, style] of [['normal', normal], ['hover', hovered]]) {
                  const bottom = style.surface ? `rgb(${rgb(style.surface, get(anchor)).join(',')})` : get(anchor);
                  cases[`${anchor}/settings-danger-${state}`] = {
                    fg: rgb(style.fg), bg: rgb(style.fill, bottom), min: 4.5,
                  };
                }
              }
              const matchHover = rgb(get('--surface-hover'), get('--gm-overlay'));
              const matchBadge = rgb(get('--surface-raised'), `rgb(${matchHover.join(',')})`);
              cases['lyrics-match/hovered-success-badge'] = {fg: rgb(get('--success')), bg: matchBadge, min: 4.5};
              const selected = getComputedStyle(choice), group = getComputedStyle(choice.parentElement);
              const backdrop = get('--gm-wash');
              const card = choice.closest('.bg-surface');
              const cardBg = card ? `rgb(${rgb(getComputedStyle(card).backgroundColor, backdrop).join(',')})` : backdrop;
              const under = rgb(group.backgroundColor, cardBg);
              const on = rgb(selected.backgroundColor, 'rgb(' + under.join(',') + ')');
              cases['preset/selected-text'] = {fg: rgb(selected.color), bg: on, min: 4.5};
              const toggle = document.querySelector('[role=switch][aria-label="Artwork tint"]');
              const knob = getComputedStyle(toggle.firstElementChild);
              const toggleBg = rgb(getComputedStyle(toggle).backgroundColor, backdrop);
              cases['artwork-switch/knob'] = {fg: rgb(knob.backgroundColor), bg: toggleBg, min: 3};
              return cases;
            }""", [normal, hovered])
            nav(page, "/now-playing?lyrics=1")
            page.wait_for_selector('[data-stage="lyrics"]')
            data.update(page.evaluate("""() => {
              const s = getComputedStyle(document.querySelector('[data-stage=lyrics]'));
              const ctx = document.createElement('canvas').getContext('2d');
              function rgb(color) {
                ctx.fillStyle = '#000'; ctx.fillStyle = color; ctx.fillRect(0,0,1,1);
                return [...ctx.getImageData(0,0,1,1).data].slice(0,3);
              }
              return Object.fromEntries(['--lyric-active','--lyric-inactive','--text-muted','--danger','--success'].map(k =>
                ['lyrics/'+k,{fg: rgb(s.getPropertyValue(k)), bg: rgb(s.backgroundColor), min: 4.5}]));
            }"""))
            result[f"{art}/{theme.lower()}"] = {
                key: {**pair, "ratio": contrast(pair["fg"], pair["bg"])} for key, pair in data.items()
            }
    return result


class PdhValue(ctypes.Structure):
    _fields_ = [("status", wt.DWORD), ("value", ctypes.c_double)]


class PdhItem(ctypes.Structure):
    _fields_ = [("name", wt.LPWSTR), ("value", PdhValue)]


def process_stats(process):
    procs = [process, *process.children(recursive=True)]
    cpu, rss = 0, 0
    for child in procs:
        try:
            times = child.cpu_times()
            cpu += times.user + times.system
            rss += child.memory_info().rss
        except psutil.NoSuchProcess:
            pass
    return cpu, rss, {child.pid for child in procs}


def idle(process, seconds=6):
    pdh = ctypes.windll.pdh
    query, counter = wt.HANDLE(), wt.HANDLE()
    opened = pdh.PdhOpenQueryW(None, 0, ctypes.byref(query)) == 0
    gpu = []
    try:
        available = opened and pdh.PdhAddEnglishCounterW(
            query, r"\GPU Engine(*)\Utilization Percentage", 0, ctypes.byref(counter)
        ) == 0
        if available:
            pdh.PdhCollectQueryData(query)
        cpu, _, ids = process_stats(process)
        start = time.monotonic()
        for second in range(1, seconds + 1):
            time.sleep(max(0, start + second - time.monotonic()))
            if not available or pdh.PdhCollectQueryData(query):
                continue
            size, count = wt.DWORD(), wt.DWORD()
            pdh.PdhGetFormattedCounterArrayW(counter, 0x200, ctypes.byref(size), ctypes.byref(count), None)
            if size.value == 0:
                continue
            buf = ctypes.create_string_buffer(size.value)
            if pdh.PdhGetFormattedCounterArrayW(counter, 0x200, ctypes.byref(size), ctypes.byref(count), buf):
                continue
            engines = {}
            for item in ctypes.cast(buf, ctypes.POINTER(PdhItem))[:count.value]:
                parts = (item.name or "").split("_", 2)
                if len(parts) == 3 and parts[0] == "pid" and int(parts[1]) in ids and item.value.status in (0, 1):
                    engines[parts[2]] = engines.get(parts[2], 0) + item.value.value
            if engines:
                gpu.append(max(engines.values()))
        after, rss, _ = process_stats(process)
        return {
            "cpuOneCorePct": round(100 * (after - cpu) / (time.monotonic() - start), 3),
            "workingSetSumMiB": round(rss / 1048576, 2),
            "gpuBusiestEngineMeanPct": round(statistics.mean(gpu), 3) if gpu else None,
            "gpuSamples": len(gpu),
        }
    finally:
        if opened:
            pdh.PdhCloseQuery(query)


def frames(page):
    return page.evaluate("""() => new Promise(resolve => {
      const durations = [];
      let prior;
      function frame(t) {
        if (prior != null) durations.push(t - prior);
        prior = t;
        if (durations.length === 120) {
          durations.sort((a, b) => a - b);
          resolve(durations[113]);
        } else requestAnimationFrame(frame);
      }
      requestAnimationFrame(frame);
    })""")


def benchmark(page, process, hwnd, startup, mode):
    active = mode == "Soft Ambient"
    setting = "soft-ambient" if active else "classic"
    assert page.evaluate("key => localStorage.getItem(key)", PRESET) == setting
    if active:
        wait(page, "document.body.dataset.gmAppearance === 'soft-ambient'")
    else:
        assert not page.locator(".gm-ambient-backdrop").count()
    fcp = "performance.getEntriesByName('first-contentful-paint')[0]?.startTime"
    wait(page, fcp)
    cold_fcp = page.evaluate(fcp)
    reload(page)
    observe_media(page)
    wait(page, fcp)
    warm_fcp = page.evaluate(fcp)
    nav(page, "/library")
    play(page, 0)
    page.get_by_role("button", name="Pause", exact=True).first.click()
    if active:
        wait(page, f"{COLOR}.startsWith('hsl(')")
    nav(page, "/")
    time.sleep(1)
    idle_data = idle(process)
    idle_frames = frames(page)
    nav_ms = []
    for _ in range(7):
        nav(page, "/")
        page.wait_for_selector('a[href="/library"]:visible')
        nav_ms.append(page.evaluate("""() => new Promise((resolve, reject) => {
          const start = performance.now();
          const timer = setTimeout(() => reject(Error('Library did not paint')), 4000);
          document.querySelector('a[href="/library"]').click();
          function check() {
            if (location.pathname === '/library' && document.querySelector('[aria-label="Play Gentle Rise by Aurora Fields"]')) {
              requestAnimationFrame(() => { clearTimeout(timer); resolve(performance.now() - start); });
            } else requestAnimationFrame(check);
          }
          requestAnimationFrame(check);
        })"""))
    nav(page, "/now-playing?lyrics=1")
    page.wait_for_selector('[data-stage="lyrics"]')
    page.get_by_role("button", name="Play", exact=True).first.click()
    wait(page, "window.qaMedia && !qaMedia.paused && qaMedia.currentTime > 0")
    lyrics_frames = frames(page)
    page.get_by_role("button", name="Pause", exact=True).first.click()
    nav(page, "/")
    USER32.ShowWindow(hwnd, 6)
    try:
        wait(page, "__TAURI_INTERNALS__.invoke('plugin:window|is_minimized', {label: 'main'})")
        time.sleep(.5)
        hidden_idle = idle(process)
    finally:
        USER32.ShowWindow(hwnd, 9)
    return {
        "preset": setting, "processLaunchToObservedShellMs": startup,
        "newProcessFcpMs": cold_fcp, "warmReloadFcpMs": warm_fcp,
        "viewport": page.evaluate("[innerWidth, innerHeight, devicePixelRatio]"),
        "idle": idle_data, "minimized": hidden_idle, "idleFrameP95Ms": idle_frames,
        "lyricsFrameP95Ms": lyrics_frames, "libraryNavMs": nav_ms,
        "libraryNavMedianMs": statistics.median(nav_ms),
    }


def warm_reload_probe(page, isolate_css=False):
    """Alternate presets in one WebView2 process to reduce startup variance."""
    page.add_init_script("""(() => {
      const observer = new MutationObserver(() => {
        if (!document.querySelector('body[data-gm-appearance="soft-ambient"]')) return;
        performance.mark('ambient-applied');
        observer.disconnect();
      });
      observer.observe(document, {subtree: true, attributes: true,
        attributeFilter: ['data-gm-appearance']});
    })()""")
    rows = []
    modes = ("Classic", "Soft Ambient", "Soft Ambient", "Classic",
             "Classic", "Soft Ambient", "Soft Ambient", "Classic")
    if isolate_css:
        modes = ("Classic", "Soft Ambient", "Ambient CSS disabled",
                 "Ambient CSS disabled", "Soft Ambient", "Classic") * 3
        preset(page, "Soft Ambient")
        original_css = page.evaluate("""async () => {
          const url = document.querySelector('link[href*=\"AmbientBackdrop-\"][rel=stylesheet]').href;
          return (await fetch(url)).text();
        }""")

        def intercept_css(route):
            css = "@media not all {" + original_css + "}" if disable_css else original_css
            route.fulfill(content_type="text/css", body=css)

        page.route("**/AmbientBackdrop-*.css", intercept_css)
    for mode in modes:
        disable_css = mode == "Ambient CSS disabled"
        preset(page, "Soft Ambient" if disable_css else mode)
        nav(page, "/")
        reload(page)
        if mode != "Classic":
            wait(page, "document.body.dataset.gmAppearance === 'soft-ambient'")
        else:
            assert not page.locator(".gm-ambient-backdrop").count()
        wait(page, "performance.getEntriesByName('first-contentful-paint').length")
        result = page.evaluate("""() => ({
          fcpMs: performance.getEntriesByName('first-contentful-paint')[0].startTime,
          ambientAppliedMs: performance.getEntriesByName('ambient-applied')[0]?.startTime ?? null,
          backdropAssets: performance.getEntriesByType('resource')
            .filter(e => e.name.includes('/AmbientBackdrop-'))
            .map(e => ({startMs: e.startTime, responseEndMs: e.responseEnd})),
        })""")
        rows.append({"preset": mode, **result})
    return rows


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("exe", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("check", choices=["native", "contrast", "performance", "warm-reload"])
    dpi_options = parser.add_mutually_exclusive_group()
    dpi_options.add_argument("--dpi", type=float, choices=[1, 1.25], default=1)
    dpi_options.add_argument("--system-125", action="store_true")
    parser.add_argument("--isolate-css", action="store_true")
    args = parser.parse_args()
    exe = args.exe.resolve(strict=True)
    result = {
        "check": args.check, "exeSha256": hashlib.sha256(exe.read_bytes()).hexdigest(),
        "windows": platform.version(), "logicalCpuCount": psutil.cpu_count(), "runs": [],
    }

    def save():
        args.output.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")

    with tempfile.TemporaryDirectory(prefix="gmusic-soft-ambient-webview-", ignore_cleanup_errors=True) as tmp, sync_playwright() as pw:
        profile = Path(tmp) / "profile"
        if args.check == "performance":
            for mode in ("Classic", "Soft Ambient", "Soft Ambient", "Classic", "Classic", "Soft Ambient"):
                with launch(pw, exe, profile) as (page, _, _, _, _):
                    seed(page)
                    reload(page)
                    preset(page, mode)
                with launch(pw, exe, profile) as (page, process, hwnd, startup, browser):
                    result["webview2"] = browser
                    result["runs"].append(benchmark(page, process, hwnd, startup, mode))
                    save()
                    print(result["runs"][-1], flush=True)
        else:
            with launch(pw, exe, profile, None if args.system_125 else args.dpi) as (page, _, hwnd, _, browser):
                seed(page)
                reload(page)
                actual_dpi = page.evaluate("devicePixelRatio")
                win32_dpi = USER32.GetDpiForWindow(hwnd)
                assert abs(actual_dpi - (1.25 if args.system_125 else args.dpi)) < .02, (actual_dpi, win32_dpi)
                if args.system_125:
                    assert win32_dpi == 120, win32_dpi
                result.update(webview2=browser, dpr=actual_dpi, win32Dpi=win32_dpi)
                if args.check == "native":
                    result["runs"].append(native(page, hwnd))
                elif args.check == "warm-reload":
                    result["runs"] = warm_reload_probe(page, args.isolate_css)
                else:
                    preset(page, "Soft Ambient")
                    result["runs"].append(contrast_matrix(page))
                save()
    print(args.output)
    if args.check == "contrast":
        pairs = [pair for cases in result["runs"][0].values() for pair in cases.values()]
        failed = [pair for pair in pairs if pair["ratio"] < pair["min"]]
        print(f"{len(pairs)} contrast pairs, {len(failed)} below threshold")
        if failed:
            raise SystemExit(1)


if __name__ == "__main__":
    main()
