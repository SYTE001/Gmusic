"""Production WebView2 Phase 0 probe. See docs/OFFLINE_POLISH_STATUS.md."""

import argparse
import hashlib
import json
from pathlib import Path
import platform
import tempfile
import time

import psutil
from playwright.sync_api import sync_playwright

import verify as qa


ROWS = '[aria-label="Songs"] > [role="listitem"]'
SIZES = (100, 1000, 10000)


def memory(process, cdp):
    private = 0
    for child in [process, *process.children(recursive=True)]:
        try:
            private += child.memory_info().private
        except psutil.NoSuchProcess:
            pass
    return {"treePrivateBytes": private, "jsUsedBytes": cdp.send("Runtime.getHeapUsage")["usedSize"]}


def add_metadata(page, start, end):
    for batch in range(start, end, 250):
        qa.invoke(page, "sqlite_put_tracks", {"tracks": [{
            "id": f"offline-polish-{i}", "title": f"Fixture {i:05}", "artist": "Synthetic Artist",
            "album": "Synthetic Album", "durationMs": 8000, "fileName": f"fixture-{i:05}.wav",
            "fileSize": 0, "addedAt": 1700000000000, "playCount": 0, "isLiked": False,
            "availability": "missing", "accessMode": "desktop-path", "fingerprint": f"offline-polish-{i}",
            "metadataFromFilename": False,
        } for i in range(batch, min(end, batch + 250))]})


def scroll(page, size):
    return page.evaluate("""async ({rows, size}) => {
      const list = document.querySelector('[aria-label="Songs"]');
      const scroller = list.closest('#main-content');
      const frames = [], tasks = [];
      const observer = new PerformanceObserver(entries => tasks.push(...entries.getEntries().map(e => e.duration)));
      observer.observe({entryTypes: ['longtask']});
      const start = performance.now();
      let previous = start;
      const allMounted = () => list.children.length === size
        && list.lastElementChild.matches('[role="listitem"]');
      let reachedAllMs = allMounted() ? 0 : null;
      try {
        do {
          scroller.scrollTop = scroller.scrollHeight;
          await new Promise(requestAnimationFrame);
          const now = performance.now();
          frames.push(now - previous);
          previous = now;
          if (reachedAllMs === null && allMounted()) {
            reachedAllMs = now - start;
          }
        } while (performance.now() - start < 30000);
        tasks.push(...observer.takeRecords().map(e => e.duration));
        frames.sort((a,b) => a-b);
        return {mounted: list.querySelectorAll(rows).length, reachedAllMs,
          documentElements: document.getElementsByTagName('*').length, frames: frames.length,
          frameP95Ms: frames[Math.ceil(frames.length * .95) - 1], frameMaxMs: frames.at(-1),
          longTaskCount: tasks.length, longTaskTotalMs: tasks.reduce((a,b) => a + b, 0)};
      } finally { observer.disconnect(); }
    }""", {"rows": ROWS, "size": size})


def playback(page, hwnd, process, cdp, sample, save, soak):
    prefs = qa.invoke(page, "sqlite_get_pref_json", {"name": "app"})
    qa.invoke(page, "sqlite_put_pref_json", {
        "name": "app", "payload": {**prefs, "repeatMode": "all", "shuffle": False},
    })
    qa.reload(page)
    qa.nav(page, "/library?q=Window%20Studies")
    page.locator(ROWS).first.wait_for()
    assert page.locator(ROWS).count() == 3
    page.evaluate("""() => {
      const audio = document.querySelector('audio');
      const samples = window.qaTransitions = [];
      let pending, event;
      const begin = mode => { pending = {mode, start: performance.now(), previous: audio.currentSrc}; event = null; };
      document.addEventListener('click', e => {
        if (e.target.closest('[role="listitem"]')) begin('manual');
      }, true);
      audio.addEventListener('ended', () => begin('automatic'), true);
      audio.addEventListener('playing', () => {
        if (pending && audio.currentSrc !== pending.previous) event = performance.now();
      });
      audio.addEventListener('timeupdate', () => {
        if (!pending || event == null || audio.paused || audio.currentTime <= 0) return;
        samples.push({mode: pending.mode, playingMs: event - pending.start,
          advancingMs: performance.now() - pending.start,
          basename: decodeURIComponent(audio.currentSrc).replaceAll(String.fromCharCode(92), '/').split('/').at(-1)});
        pending = null;
      });
    }""")
    for index in range(21):
        qa.play_button(page, index % 3).click()
        qa.wait(page, f"qaTransitions.filter(s => s.mode === 'manual').length === {index + 1}", timeout=15000)
    sample["manual"] = page.evaluate("qaTransitions.filter(s => s.mode === 'manual').slice(1)")
    save()
    qa.wait(page, "qaTransitions.filter(s => s.mode === 'automatic').length >= 10", timeout=130000)
    sample["automaticForeground"] = page.evaluate("qaTransitions.filter(s => s.mode === 'automatic')")
    initial = len(sample["automaticForeground"])
    qa.USER32.ShowWindow(hwnd, 6)
    try:
        assert qa.USER32.IsIconic(hwnd), "QA window did not minimize"
        qa.wait(page, f"qaTransitions.filter(s => s.mode === 'automatic').length >= {initial + 10}", timeout=130000)
    finally:
        qa.USER32.ShowWindow(hwnd, 9)
        sample["automaticDuringMinimizeWindow"] = page.evaluate(
            "start => qaTransitions.filter(s => s.mode === 'automatic').slice(start)", initial
        )
    sample["restorePlaying"] = page.evaluate("!document.querySelector('audio').paused")
    save()
    wav_names = [path.name for path in sorted(Path("test-media").glob("*.wav"))]
    automatic = sample["automaticForeground"] + sample["automaticDuringMinimizeWindow"]
    assert [entry["basename"] for entry in sample["manual"]] == [wav_names[i % 3] for i in range(1, 21)]
    assert [entry["basename"] for entry in automatic] == [wav_names[i % 3] for i in range(len(automatic))]
    assert sample["restorePlaying"], "Playback was paused after restoring the QA window"
    if soak:
        sample["soak"] = []
        start = time.monotonic()
        initial = page.evaluate("qaTransitions.length")
        for seconds in range(0, 1801, 300):
            time.sleep(max(0, start + seconds - time.monotonic()))
            sample["soak"].append({"seconds": seconds, **memory(process, cdp),
                                   "switches": page.evaluate("qaTransitions.length") - initial})
            save()
        assert sample["soak"][-1]["switches"] >= 100, "Soak missed the transition target"
        page.get_by_role("button", name="Pause", exact=True).first.click()
        assert page.evaluate("document.querySelector('audio').paused")
        time.sleep(30)
        sample["pausedAfter30Seconds"] = memory(process, cdp)
        save()


def startup(pw, executable, profile, samples, save):
    for _ in range(5):
        with qa.launch(pw, executable, profile, 0, shell_timeout=60000) as (page, _, _, shell, _):
            page.set_default_timeout(60000)
            observed = time.perf_counter()
            page.locator('[data-testid="intro-splash"]').wait_for(state="hidden")
            interactive = time.perf_counter()
            page.locator('[aria-label="Quick access"]').wait_for()
            ready = time.perf_counter()
            sample = {"processToObservedInteractiveMs": shell + 1000 * (interactive - observed),
                      "observedInteractiveToReadyMs": 1000 * (ready - interactive)}
            started = time.perf_counter()
            qa.reload(page)
            interactive = time.perf_counter()
            page.locator('[aria-label="Quick access"]').wait_for()
            sample["reloadToObservedShellMs"] = 1000 * (interactive - started)
            sample["reloadShellToObservedReadyMs"] = 1000 * (time.perf_counter() - interactive)
            samples.append(sample)
            save()
            print(json.dumps(sample), flush=True)


def run(executable, identifier, output, mode, soak):
    assert identifier.startswith("com.gmusic.offlinepolish"), "Use an isolated QA build"
    qa.ACCESS = identifier
    results = {"exeSha256": hashlib.sha256(executable.read_bytes()).hexdigest(),
               "host": platform.platform(), "cpu": platform.processor(), "ramBytes": psutil.virtual_memory().total,
               "sizes": []}
    with output.open("x", encoding="utf-8") as file:
        def save():
            file.seek(0)
            json.dump(results, file, indent=2)
            file.truncate()
            file.flush()

        try:
            with tempfile.TemporaryDirectory(prefix="gmusic-offline-polish-", ignore_cleanup_errors=True) as profile, sync_playwright() as pw:
                if mode == "startup":
                    results["startup"] = []
                    startup(pw, executable, Path(profile), results["startup"], save)
                    return
                with qa.launch(pw, executable, Path(profile), 0, shell_timeout=60000) as (page, process, hwnd, shell, browser):
                    page.set_default_timeout(60000)
                    ids = {track["id"] for track in qa.invoke(page, "sqlite_list_tracks")}
                    count = len(ids)
                    if ids:
                        expected = {f"ambient-qa-{i}" for i in range(3)}
                        expected.update(f"offline-polish-{i}" for i in range(3, count))
                        assert ids == expected and count in (3, *SIZES), "Unexpected QA library data"
                    results.update(browser=browser, firstProcessObservedShellMs=shell,
                                   viewport=page.evaluate("[innerWidth, innerHeight, devicePixelRatio]"))
                    cdp = page.context.new_cdp_session(page)
                    qa.wait(page, "async () => (await __TAURI_INTERNALS__.invoke('get_desktop_persistence_status')).authority === 'sqlite'")
                    time.sleep(2)
                    if not ids:
                        results["emptyIdle"] = memory(process, cdp)
                        qa.seed(page)
                        count = 3
                    if mode == "playback":
                        results["playback"] = {}
                        playback(page, hwnd, process, cdp, results["playback"], save, soak)
                        return
                    for size in (size for size in SIZES if size >= count):
                        add_metadata(page, count, size)
                        assert len(qa.invoke(page, "sqlite_list_tracks")) == size
                        count = size
                        # Tauri serves the entry HTML at /; use the app router for /library.
                        qa.nav(page, "/")
                        started = time.perf_counter()
                        qa.reload(page)
                        observed_shell = time.perf_counter()
                        qa.nav(page, "/library")
                        page.locator(ROWS).first.wait_for()
                        observed_rows = time.perf_counter()
                        time.sleep(2)
                        sample = {"tracks": size, "initialMounted": page.locator(ROWS).count(),
                                  "reloadToObservedShellMs": 1000 * (observed_shell - started),
                                  "shellToObservedLibraryRowsMs": 1000 * (observed_rows - observed_shell),
                                  "initialMemory": memory(process, cdp)}
                        results["sizes"].append(sample)
                        sample["scroll"] = scroll(page, size)
                        time.sleep(2)
                        sample["scrolledMemory"] = memory(process, cdp)
                        assert sample["scroll"]["mounted"] <= size
                        print(json.dumps(sample), flush=True)
                        save()
        finally:
            save()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("executable", type=Path)
    parser.add_argument("identifier")
    parser.add_argument("output", type=Path)
    workload = parser.add_mutually_exclusive_group()
    workload.add_argument("--startup-only", action="store_true")
    workload.add_argument("--playback-only", action="store_true")
    workload.add_argument("--soak", action="store_true", help="Continue playback for 30 minutes after transition timing")
    args = parser.parse_args()
    mode = "startup" if args.startup_only else "playback" if args.playback_only or args.soak else "scroll"
    run(args.executable.resolve(strict=True), args.identifier, args.output, mode, args.soak)
