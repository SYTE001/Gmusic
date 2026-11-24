import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { usePlaybackStore } from "../../stores/playbackStore";
import { useLibraryStore } from "../../stores/libraryStore";
import { useSettingsStore } from "../../stores/settingsStore";
import { useLyricsStore } from "../../stores/lyricsStore";
import { repository } from "../../services/indexeddb/LibraryRepository";
import type { AudioEngine } from "../../services/audio/engine";
import type { Track, TrackLyrics } from "../../types";

/**
 * LyricsView + AmllLyricPlayer wiring. jsdom has no layout, so the AMLL
 * DomLyricPlayer is replaced by a small fake that records the data and clock
 * it is fed, marks the active line, and emits the same `click` event shape.
 */
type FakeLine = { words: { word: string; startTime: number; endTime: number }[]; startTime: number; endTime: number };

const players: FakePlayer[] = [];

class FakePlayer extends EventTarget {
  element = document.createElement("div");
  lines: FakeLine[] = [];
  clock = 0;
  playing = false;
  disposed = false;
  springEnabled = true;
  scaleEnabled = true;
  blurEnabled = true;
  autoSeekDetection = true;
  overscanPx = 300;
  lyricProcessConfig: unknown = null;
  constructor() {
    super();
    this.element.setAttribute("data-testid", "amll");
    players.push(this);
  }
  getElement() {
    return this.element;
  }
  setEnableBlur(enable: boolean) {
    this.blurEnabled = enable;
  }
  setEnableScale(enable: boolean) {
    this.scaleEnabled = enable;
  }
  setEnableSpring(enable: boolean) {
    this.springEnabled = enable;
  }
  setEnableAutoSeekDetection(enable: boolean) {
    this.autoSeekDetection = enable;
  }
  setOverscanPx(px: number) {
    this.overscanPx = px;
  }
  setLyricProcessConfig(config: unknown) {
    this.lyricProcessConfig = config;
  }
  setLyricLines(lines: FakeLine[]) {
    this.lines = lines;
    this.render();
  }
  setCurrentTime(ms: number) {
    this.clock = ms;
    this.render();
  }
  update() {}
  pause() {
    this.playing = false;
  }
  resume() {
    this.playing = true;
  }
  dispose() {
    this.disposed = true;
  }
  private render() {
    let active = -1;
    this.lines.forEach((line, index) => {
      if (line.startTime <= this.clock) active = index;
    });
    this.element.replaceChildren(
      ...this.lines.map((line, index) => {
        const el = document.createElement("div");
        el.dataset.line = String(index);
        if (index === active) el.dataset.active = "true";
        el.textContent = line.words.map((w) => w.word).join("");
        el.addEventListener("click", () => {
          const event = Object.assign(new Event("click"), { line: { getLine: () => line } });
          this.dispatchEvent(event);
        });
        return el;
      }),
    );
  }
}

vi.mock("@applemusic-like-lyrics/core", () => ({
  DomLyricPlayer: FakePlayer,
  LayoutReason: { PlaybackTick: 0 },
  LayoutReasonStrategyMap: { 0: { disableStagger: false } },
}));
vi.mock("@applemusic-like-lyrics/core/style.css", () => ({}));

import { LyricsView } from "./LyricsView";

const track: Track = {
  id: "amll-track",
  title: "AMLL Song",
  artist: "Artist",
  album: "",
  trackNumber: null,
  albumTrackCount: null,
  durationMs: 60000,
  fileName: "a.wav",
  fileSize: 1,
  mimeType: "audio/wav",
  addedAt: 1,
  lastPlayedAt: null,
  playCount: 0,
  isLiked: false,
  availability: "available",
  accessMode: "stored-copy",
  fingerprint: null,
  metadataFromFilename: false,
};

const base = { trackId: track.id, offsetMs: 0, updatedAt: 1, skippedLines: 0 };

const wordLyrics: TrackLyrics = {
  ...base,
  format: "lrc",
  lines: [
    {
      timeMs: 1000,
      text: "Word up now",
      words: [
        { text: "Word", startMs: 1000, endMs: 1500 },
        { text: "up", startMs: 1500, endMs: 2000 },
        { text: "now", startMs: 2000, endMs: null },
      ],
    },
    { timeMs: 5000, text: "second line" },
  ],
  sourceName: "w.lrc",
  origin: { kind: "lrcmux", recordId: 1, fetchedAt: 1, capability: "word" },
};

const lineOnlyLyrics: TrackLyrics = {
  ...base,
  format: "lrc",
  lines: [
    { timeMs: 1000, text: "first line" },
    { timeMs: 5000, text: "second line" },
  ],
  sourceName: "l.lrc",
  origin: { kind: "lrcmux", recordId: 2, fetchedAt: 1, capability: "line" },
};

const plainLyrics: TrackLyrics = {
  ...base,
  format: "txt",
  lines: [
    { timeMs: null, text: "just words" },
    { timeMs: null, text: "no timing" },
  ],
  sourceName: "p.txt",
  origin: { kind: "lrcmux", recordId: 3, fetchedAt: 1, capability: "plain" },
};

let audioClockSec = 0;

function installEngine() {
  const engine = {
    get element() {
      return {} as HTMLAudioElement;
    },
    get currentTimeSec() {
      return audioClockSec;
    },
    dispose() {},
  } as unknown as AudioEngine;
  usePlaybackStore.getState().setEngineForTests(engine);
}

async function renderView(
  lyrics: TrackLyrics,
  style: "line" | "word",
  playback: { isPlaying?: boolean } = {},
  viewProps: {
    mobile?: boolean;
    settingsOpen?: boolean;
    onSettingsOpenChange?: (open: boolean) => void;
  } = {},
) {
  await repository.clearAllData();
  await repository.putLyrics(lyrics);
  useSettingsStore.setState((current) => ({ prefs: { ...current.prefs, lyricsStyle: style } }));
  // Discovery (network) is out of scope here; stored lyrics are the input.
  useLyricsStore.setState({ status: "idle", trackId: null, candidates: [], resolveForTrack: vi.fn().mockResolvedValue(undefined) });
  useLibraryStore.setState({ tracks: [track], playlists: [], status: "ready", loadError: null });
  usePlaybackStore.setState({
    currentTrackId: track.id,
    isPlaying: playback.isPlaying ?? false,
    status: "ready",
    currentTimeMs: 0,
    durationMs: 60000,
    queueTrackIds: [track.id],
    queueIndex: 0,
    contextTrackIds: [track.id],
    context: { type: "library", label: "L" },
  });
  installEngine();
  return render(
    <MemoryRouter>
      <LyricsView {...viewProps} />
    </MemoryRouter>,
  );
}

function seekTo(ms: number) {
  audioClockSec = ms / 1000;
  act(() => {
    usePlaybackStore.setState({ currentTimeMs: ms });
  });
}

describe("LyricsView with the AMLL player", () => {
  beforeEach(() => {
    players.length = 0;
    audioClockSec = 0;
  });

  it("mounts the player lazily and renders the active line from the audio clock", async () => {
    await renderView(lineOnlyLyrics, "line");
    expect(await screen.findByText("first line")).toBeTruthy();
    seekTo(6000);
    await waitFor(() => {
      expect(document.querySelector('[data-active="true"]')?.textContent).toBe("second line");
    });
  });

  it("seeks the playback engine when a timed line is clicked", async () => {
    await renderView(lineOnlyLyrics, "line");
    const seek = vi.fn();
    usePlaybackStore.setState({ seek });
    fireEvent.click(await screen.findByText("second line"));
    expect(seek).toHaveBeenCalledWith(5000);
  });

  it("seeks with Enter and Space on keyboard-focused lyric lines (Phase 8C)", async () => {
    // dataManager presence switches the fake into the real single-container
    // DOM path, where the hand-built line wrappers carry the keyboard roles.
    (FakePlayer.prototype as unknown as { dataManager?: object }).dataManager = {};
    try {
      const { container } = await renderView(lineOnlyLyrics, "line");
      await waitFor(() => {
        expect(container.querySelectorAll(".gm-lyric-line").length).toBe(2);
      });
      const seek = vi.fn();
      usePlaybackStore.setState({ seek });
      const interactive = container.querySelectorAll<HTMLElement>(".gm-lyric-line")[1];
      expect(interactive.getAttribute("role")).toBe("button");
      expect(interactive.getAttribute("tabindex")).toBe("0");

      fireEvent.keyDown(interactive, { key: "Enter" });
      expect(seek).toHaveBeenCalledWith(5000);

      fireEvent.keyDown(interactive, { key: " " });
      expect(seek).toHaveBeenCalledTimes(2);
    } finally {
      delete (FakePlayer.prototype as unknown as { dataManager?: object }).dataManager;
    }
  });

  it("marks the active lyric line with aria-current and exposes lines as buttons (Phase 8C)", async () => {
    (FakePlayer.prototype as unknown as { dataManager?: object }).dataManager = {};
    try {
      const { container } = await renderView(lineOnlyLyrics, "line");
      await waitFor(() => {
        expect(container.querySelectorAll(".gm-lyric-line").length).toBe(2);
      });
      const lines = container.querySelectorAll<HTMLElement>(".gm-lyric-line");
      lines.forEach((line, index) => {
        expect(line.getAttribute("aria-label")).toBe(`Seek to lyric line ${index + 1}`);
      });

      seekTo(6000);
      await waitFor(() => {
        const active = container.querySelector('[data-active="true"]');
        expect(active?.getAttribute("aria-current")).toBe("true");
      });
    } finally {
      delete (FakePlayer.prototype as unknown as { dataManager?: object }).dataManager;
    }
  });

  it("applies the per-song offset to the player clock and to click seeks, without touching the record", async () => {
    await renderView({ ...lineOnlyLyrics, offsetMs: 2000 }, "line");
    await screen.findByText("first line");
    // Audio at 3000 ms with +2000 ms offset is lyric time 1000 ms: first line.
    seekTo(3000);
    await waitFor(() => expect(document.querySelector('[data-active="true"]')?.textContent).toBe("first line"));
    expect(players[0].clock).toBe(1000);

    const seek = vi.fn();
    usePlaybackStore.setState({ seek });
    fireEvent.click(screen.getByText("second line"));
    expect(seek).toHaveBeenCalledWith(7000);
    expect((await repository.getLyrics(track.id))?.lines).toEqual(lineOnlyLyrics.lines);
  });

  it("re-syncs immediately and persists when the offset buttons are used", async () => {
    await renderView(lineOnlyLyrics, "line");
    await screen.findByText("first line");
    seekTo(1000);
    await waitFor(() => expect(players[0].clock).toBe(1000));

    fireEvent.click(screen.getByLabelText("Shift lyrics half a second later"));
    await waitFor(() => expect(players[0].clock).toBe(500));
    await waitFor(async () => expect((await repository.getLyrics(track.id))?.offsetMs).toBe(500));
  });

  it("keeps mobile lyrics settings closed by default and dismisses the sheet reliably", async () => {
    const onSettingsOpenChange = vi.fn();
    const { rerender } = await renderView(lineOnlyLyrics, "line", {}, {
      mobile: true,
      settingsOpen: false,
      onSettingsOpenChange,
    });
    await screen.findByText("first line");
    expect(screen.queryByRole("dialog", { name: "Lyrics settings" })).toBeNull();
    expect(screen.queryByLabelText("Shift lyrics half a second later")).toBeNull();

    rerender(
      <MemoryRouter>
        <LyricsView mobile settingsOpen onSettingsOpenChange={onSettingsOpenChange} />
      </MemoryRouter>,
    );
    const dialog = screen.getByRole("dialog", { name: "Lyrics settings" });
    expect(screen.getByText("Synced lyrics · line sync")).toBeTruthy();

    fireEvent.click(screen.getByLabelText("Shift lyrics half a second later"));
    await waitFor(async () => expect((await repository.getLyrics(track.id))?.offsetMs).toBe(500));

    const closeButton = screen.getByRole("button", { name: "Close lyrics settings" });
    closeButton.focus();
    fireEvent.keyDown(closeButton, { key: "Escape" });
    expect(onSettingsOpenChange).toHaveBeenCalledWith(false);

    fireEvent.click(dialog.parentElement as HTMLElement);
    expect(onSettingsOpenChange).toHaveBeenCalledTimes(2);

    fireEvent.click(closeButton);
    expect(onSettingsOpenChange).toHaveBeenCalledTimes(3);
  });

  it("feeds real word timings in word style and whole lines in line style", async () => {
    await renderView(wordLyrics, "word");
    await screen.findByText("Word up now");
    expect(players[0].lines[0].words.map((w) => w.word)).toEqual(["Word", " up", " now"]);
    expect(players[0].lines[1].words).toHaveLength(1);
  });

  it("forces single-word lines in line style", async () => {
    await renderView(wordLyrics, "line");
    await screen.findByText("Word up now");
    expect(players[0].lines[0].words).toHaveLength(1);
  });

  it("keeps the badge honest: word style on line-only lyrics is flagged and fed single words", async () => {
    await renderView(lineOnlyLyrics, "word");
    await screen.findByText("first line");
    expect(players[0].lines.every((line) => line.words.length === 1)).toBe(true);
    expect(screen.getByText(/Synced lyrics.*line sync/)).toBeTruthy();
    expect(screen.getByText(/word style inactive/)).toBeTruthy();
  });

  it("reports word sync only when the payload has word timestamps", async () => {
    await renderView(wordLyrics, "word");
    await screen.findByText("Word up now");
    expect(screen.getByText(/Synced lyrics.*word sync/)).toBeTruthy();
  });

  it("passes playing state to the player and disposes it on unmount", async () => {
    const { unmount } = await renderView(lineOnlyLyrics, "line", { isPlaying: true });
    await screen.findByText("first line");
    expect(players[0].playing).toBe(true);
    act(() => {
      usePlaybackStore.setState({ isPlaying: false });
    });
    await waitFor(() => expect(players[0].playing).toBe(false));
    unmount();
    expect(players[0].disposed).toBe(true);
  });

  it("renders plain lyrics with the existing static UI, without creating a player", async () => {
    await renderView(plainLyrics, "word");
    expect(await screen.findByText("just words")).toBeTruthy();
    expect(screen.getByText(/Plain text.*not synchronized/)).toBeTruthy();
    expect(players).toHaveLength(0);
  });

  it("disables AMLL spring simulation, scale loops, timestamp advance, and virtualization for zero-shift sync", async () => {
    await renderView(wordLyrics, "word");
    await screen.findByText("Word up now");
    expect(players[0].springEnabled).toBe(false);
    expect(players[0].scaleEnabled).toBe(false);
    expect(players[0].blurEnabled).toBe(false);
    expect(players[0].autoSeekDetection).toBe(false);
    expect(players[0].overscanPx).toBe(100000);
    expect(players[0].lyricProcessConfig).toEqual({
      optimizeOptions: {
        tryAdvanceStartTime: false,
        resetLineTimestamps: false,
        cleanUnintentionalOverlaps: false,
        syncMainAndBackgroundLines: false,
        normalizeSpaces: false,
      },
    });
  });

  it("intercepts float-word and all emphasize-word-* animations while preserving regular animations", async () => {
    await renderView(wordLyrics, "word");
    await screen.findByText("Word up now");

    const testEl = document.createElement("div");
    document.body.appendChild(testEl);

    // float-word is intercepted with a dummy noop animation
    const floatAni = testEl.animate([{ transform: "translateY(0)" }, { transform: "translateY(-10px)" }], {
      id: "float-word",
    });
    expect(floatAni.id).toBe("float-word");
    expect(floatAni.playState).toBe("idle");
    expect(floatAni.currentTime).toBe(0);

    // emphasize-word-float and per-character emphasize-word-char-0 are intercepted
    const empAni = testEl.animate([], { id: "emphasize-word-float" });
    expect(empAni.id).toBe("emphasize-word-float");
    expect(empAni.playState).toBe("idle");

    const glowAni = testEl.animate([], { id: "emphasize-word-a-0" });
    expect(glowAni.id).toBe("emphasize-word-a-0");
    expect(glowAni.playState).toBe("idle");

    testEl.remove();
  });

  it("preserves individual word timestamps and word sync structures intact", async () => {
    await renderView(wordLyrics, "word");
    await screen.findByText("Word up now");

    const line0 = players[0].lines[0];
    expect(line0.words).toHaveLength(3);
    expect(line0.words[0]).toEqual({ word: "Word", startTime: 1000, endTime: 1500 });
    expect(line0.words[1]).toEqual({ word: " up", startTime: 1500, endTime: 2000 });
    expect(line0.words[2]).toEqual({ word: " now", startTime: 2000, endTime: 5000 });
  });

  it("renders visible lyric lines and word spans in the real single-container DOM path and scrolls via translate3d", async () => {
    (FakePlayer.prototype as unknown as { dataManager?: object }).dataManager = {};
    try {
      const { container } = await renderView(wordLyrics, "word");
      await waitFor(() => {
        expect(container.querySelectorAll(".gm-lyric-line").length).toBe(2);
      });

      const scrollTrack = container.querySelector(".gm-amll-scroll-track") as HTMLElement | null;
      expect(scrollTrack).not.toBeNull();
      expect(scrollTrack?.style.transform).toMatch(/^translate3d\(0,\s*-?\d+px,\s*0\)$/);

      const lineEls = container.querySelectorAll(".gm-lyric-line");
      expect(lineEls[0].textContent).toBe("Word up now");
      expect(lineEls[1].textContent).toBe("second line");

      // Advance clock to 1600ms -> line 0 active, first 2 words sung ("Word", " up")
      seekTo(1600);
      await waitFor(() => {
        expect(lineEls[0].classList.contains("gm-lyric-line--active")).toBe(true);
      });
      const sungWords = lineEls[0].querySelectorAll(".gm-lyric-word--sung");
      expect(sungWords.length).toBe(2);

      // Advance clock to 5500ms -> line 1 active, line 0 inactive
      seekTo(5500);
      await waitFor(() => {
        expect(lineEls[0].classList.contains("gm-lyric-line--active")).toBe(false);
        expect(lineEls[1].classList.contains("gm-lyric-line--active")).toBe(true);
      });

      // Clicking line 0 seeks to 1000ms
      const seek = vi.fn();
      usePlaybackStore.setState({ seek });
      fireEvent.click(lineEls[0]);
      expect(seek).toHaveBeenCalledWith(1000);
    } finally {
      delete (FakePlayer.prototype as unknown as { dataManager?: object }).dataManager;
    }
  });
});
