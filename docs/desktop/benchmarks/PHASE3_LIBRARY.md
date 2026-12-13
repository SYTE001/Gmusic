# Phase 3 performance measurements

## Runtime and method

Windows build 26200 on the Lenovo 20JRS00J0E host, Intel Core i5-6300U, headless Chrome 158.0.8127.108 at 1280 x 800. Each size used a new browser context, synthetic IndexedDB metadata and a production build. External HTTPS and service workers were blocked. The fixture contains no personal media.

Run `npm run build`, then run `python docs/desktop/benchmarks/phase3-library.py` from the repository root with Python Playwright and Chrome installed. Repeat in a worktree at baseline `02cb704` using the same script. Close other benchmark processes first.

These are single runs per size. First rows is the first Library row DOM commit after reload. The scroll probe performs 34 jumps across the available scroll range and measures the p95 time through two animation frame callbacks, including scheduling and rendering work. Search measures five filter edits through two frame callbacks and reports the median. Heap is renderer JavaScript heap after forced GC. It excludes decoded images, OS working set, and GPU memory.

| Fixture | Initial / peak rows | Scroll p95 (ms) | Search median (ms) | First rows (ms) | Heap after scrolling (MiB) |
|---|---:|---:|---:|---:|---:|
| 500 | 300 / 500 → 17 / 27 | 335 → 133 | 108 → 90 | 1,162 → 1,615 | 18.3 → 7.6 |
| 2,000 | 300 / 2,000 → 17 / 27 | 938 → 87 | 366 → 245 | 1,067 → 679 | 49.9 → 8.3 |
| 10,000 | 300 / 2,000 → 17 / 26 | 644 → 78 | 617 → 151 | 1,977 → 2,025 | 53.3 → 10.7 |

The baseline 10,000-track run reached 2,000 mounted rows within the fixed scroll sequence. The candidate reached the last row in the same sequence. The 500-track run regressed on time to first rows and the 10,000-track first-row time was roughly flat. Startup remains variable across runs. The primary gains are bounded DOM size, scroll response and retained heap.

A separate 10,000-track Node filter and title-sort probe took 42.4 ms median without caching. The list now caches the same four normalized fields by track object. Updates replace the object and naturally invalidate it. The browser search numbers measure windowing and normalization caching together.

## Startup and native scope

The original intro held the window until roughly 5.45–5.53 seconds in the baseline browser runs although rows were already rendered by 1.07–1.98 seconds. Keeping the intro enabled retains the original composition and crossfade. The Settings toggle can skip it on the next reload or launch. In a paired 10,000-track candidate check, the enabled reload rendered rows at 1.61 seconds and cleared the overlay at 5.45 seconds. The disabled reload rendered visible rows at 2.23 seconds, with no overlay. This measures browser reloads with a reset intro session, not native cold launch.

The existing Soft Ambient renderer already pauses hidden work and listens for minimize. The artwork URL cache already has a 500-entry LRU. Earlier WebView2 idle and minimize measurements are in [the Soft Ambient benchmark](soft-ambient/performance-final.json). They describe a prior build. This phase did not change the backdrop, media clock or artwork and lyrics caches. A current WebView2 process-tree profile through playback, minimize and repeated changes remains outstanding, as does mobile hardware profiling.
