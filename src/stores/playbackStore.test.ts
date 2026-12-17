import { beforeEach, describe, expect, it, vi } from "vitest";
import { useNotchOpen } from "../features/notch/controller";
import { useDynamicIslandStore } from "./dynamicIslandStore";
import { writeFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { usePlaybackStore, bindPlaybackHelpers, refreshPreparedTrack, resetPlaybackRuntime } from "./playbackStore";
import type { AudioEngine, EngineEvents, MediaFailure } from "../services/audio/engine";
import { AutoplayBlockedError } from "../services/audio/engine";
import { resolveTrackSource } from "../services/file-access/FileAccessService";
import { repository } from "../services/indexeddb/LibraryRepository";
import { getObjectUrlStats, resetObjectUrlStats } from "../utils/perf";
import type { Track } from "../types";

/** Deterministic engine double — no real audio in jsdom. */
class FakeEngine implements AudioEngine {
  element: HTMLAudioElement | null = null;
  src: string | null = null;
  playing = false;
  time = 0;
  duration = 120;
  volume = 1;
  muted = false;
  /** Source generation, bumped on every setSource like the real engine. */
  sourceGen = 0;
  /** When set, play() rejects with this value (AbortError simulations). */
  playError: unknown = null;
  #events: EngineEvents;

  constructor(events: EngineEvents) {
    this.#events = events;
  }

  get sourceGeneration(): number {
    return this.sourceGen;
  }

  setSource(url: string | null) {
    this.sourceGen += 1;
    if (this.element) Object.defineProperty(this.element, "ended", { configurable: true, value: false });
    this.src = url;
    if (url !== null) this.#events.onDurationChange(this.duration);
  }
  async play() {
    if (this.playError !== null) throw this.playError;
    this.playing = true;
    this.#events.onPlayStateChange(true);
  }
  pause() {
    this.playing = false;
    this.#events.onPlayStateChange(false);
  }
  get currentTimeSec() {
    return this.time;
  }
  seekSec(seconds: number) {
    this.time = seconds;
    this.#events.onTimeUpdate(seconds);
  }
  get durationSec() {
    return this.duration;
  }
  setVolume(volume: number) {
    this.volume = volume;
  }
  setMuted(muted: boolean) {
    this.muted = muted;
  }
  dispose() {
    this.playing = false;
  }

  // Test helpers
  advance(seconds: number) {
    this.time += seconds;
    this.#events.onTimeUpdate(this.time);
  }
  finish() {
    if (this.element) Object.defineProperty(this.element, "ended", { configurable: true, value: true });
    this.#events.onEnded();
  }
  fail(code: number) {
    this.#events.onError({ code, message: "fake" } satisfies MediaFailure);
  }
}

function makeTrack(overrides: Partial<Track> = {}): Track {
  return {
    id: `t${Math.random().toString(36).slice(2, 8)}`,
    title: "Song",
    artist: "Artist",
    album: "",
    trackNumber: null,
    albumTrackCount: null,
    durationMs: 120000,
    fileName: "song.mp3",
    fileSize: 1,
    mimeType: "audio/mpeg",
    addedAt: 1,
    lastPlayedAt: null,
    playCount: 0,
    isLiked: false,
    availability: "available",
    accessMode: "stored-copy",
    fingerprint: null,
    metadataFromFilename: false,
    ...overrides,
  };
}

let engine: FakeEngine;
const tracks: Track[] = [];

describe("playback store", () => {
  beforeEach(async () => {
    resetPlaybackRuntime();
    await repository.clearAllData();
    tracks.length = 0;
    const a = makeTrack({ id: "a", title: "A" });
    const b = makeTrack({ id: "b", title: "B" });
    const c = makeTrack({ id: "c", title: "C" });
    const ghost = makeTrack({ id: "ghost", title: "Ghost" });
    tracks.push(a, b, c, ghost);
    for (const track of [a, b, c]) {
      await repository.putAudioBlob(track.id, new Blob(["audio-bytes"]));
    }
    // "ghost" gets metadata only — no stored audio and no handle — to exercise
    // the missing-source path.
    await repository.putTracks(tracks);

    bindPlaybackHelpers({
      libraryTracks: () => tracks,
      getTrackForPlayback: async (id) => tracks.find((track) => track.id === id),
      currentTrack: () => undefined,
      notifyTrackStarted: async () => undefined,
      markTrackAvailability: async (id, availability) => {
        await repository.updateTrack(id, { availability });
      },
      persistPrefs: () => undefined,
      persistPosition: () => undefined,
      resolveSource: resolveTrackSource,
    });

    engine = new FakeEngine({
      onTimeUpdate: (sec) => usePlaybackStore.setState({ currentTimeMs: sec * 1000 }),
      onDurationChange: (sec) => usePlaybackStore.setState({ durationMs: sec !== null ? sec * 1000 : null }),
      onPlayStateChange: (isPlaying) => {
        if (isPlaying) usePlaybackStore.setState({ isPlaying: true, autoplayBlocked: false, status: "ready" });
        else if (usePlaybackStore.getState().status !== "loading") usePlaybackStore.setState({ isPlaying: false });
      },
      onBufferingChange: (isBuffering) => usePlaybackStore.setState({ isBuffering }),
      onSeeked: () => usePlaybackStore.getState().syncFromEngine(),
      onEnded: () => usePlaybackStore.getState().handleEngineEnded(),
      onError: (failure) => usePlaybackStore.getState().handleEngineError(failure),
    });
    usePlaybackStore.getState().setEngineForTests(engine);

    usePlaybackStore.setState({
      currentTrackId: null,
      currentTimeMs: 0,
      durationMs: null,
      isPlaying: false,
      isBuffering: false,
      shuffleEnabled: false,
      repeatMode: "off",
      queueTrackIds: [],
      queueIndex: -1,
      contextTrackIds: [],
      context: null,
      status: "idle",
      error: null,
      autoplayBlocked: false,
    });
  });

  it("suppresses legacy playback cards only while the Windows Island is open", async () => {
    const player = usePlaybackStore.getState();
    const notifications = useDynamicIslandStore.getState;
    notifications().reset();
    useNotchOpen.setState(true);
    try {
      player.playContext(["a", "b"], 0, { type: "library", label: "Library" });
      await waitForStore(() => engine.playing);
      player.pause();
      player.seek(5000);
      expect(engine.time).toBe(5);
      player.play();
      await waitForStore(() => engine.playing);
      await player.startTrack("b", { autoplay: true });
      expect(notifications()).toMatchObject({ current: null, queue: [], stage: "idle" });
      useNotchOpen.setState(false);
      player.pause();
      expect(notifications().current).toMatchObject({ kind: "media", trackId: "b" });
    } finally {
      useNotchOpen.setState(false);
      notifications().reset();
    }
  });

  it("plays a context starting at the chosen index", async () => {
    usePlaybackStore.getState().playContext(["a", "b", "c"], 1, { type: "library", label: "Library" });
    await waitForStore(() => usePlaybackStore.getState().status === "ready");
    const state = usePlaybackStore.getState();
    expect(state.currentTrackId).toBe("b");
    expect(state.queueIndex).toBe(1);
    expect(state.isPlaying).toBe(true);
    expect(engine.src).toContain("blob:");
  });

  it("advances, wraps, and stops per repeat mode", async () => {
    usePlaybackStore.getState().playContext(["a", "b"], 0, { type: "library", label: "L" });
    await waitForStore(() => usePlaybackStore.getState().status === "ready");

    usePlaybackStore.getState().next(true);
    await waitForStore(() => usePlaybackStore.getState().currentTrackId === "b");

    // off: stop at the end
    usePlaybackStore.getState().next(true);
    await Promise.resolve();
    expect(usePlaybackStore.getState().isPlaying).toBe(false);
    expect(usePlaybackStore.getState().status).toBe("ended");

    // all: wrap back to the first track
    usePlaybackStore.setState({ repeatMode: "all" });
    usePlaybackStore.getState().playContext(["a", "b"], 1, { type: "library", label: "L" });
    await waitForStore(() => usePlaybackStore.getState().status === "ready" && usePlaybackStore.getState().currentTrackId === "b");
    usePlaybackStore.getState().next(true);
    await waitForStore(() => usePlaybackStore.getState().currentTrackId === "a");

    // one: explicit next still advances
    usePlaybackStore.setState({ repeatMode: "one" });
    usePlaybackStore.getState().next(true);
    await waitForStore(() => usePlaybackStore.getState().currentTrackId === "b");
  });

  it("repeats the current track on natural end with repeat one", async () => {
    usePlaybackStore.setState({ repeatMode: "one" });
    usePlaybackStore.getState().playContext(["a", "b"], 0, { type: "library", label: "L" });
    await waitForStore(() => usePlaybackStore.getState().status === "ready");
    engine.seekSec(60);
    engine.finish();
    await Promise.resolve();
    expect(usePlaybackStore.getState().currentTrackId).toBe("a");
    expect(engine.time).toBe(0);
    expect(usePlaybackStore.getState().isPlaying).toBe(true);
  });

  it("reshuffles after the restored cycle, skips unavailable entries, and keeps the predecessor", async () => {
    tracks[3].availability = "missing";
    const state = usePlaybackStore.getState();
    usePlaybackStore.setState({ shuffleEnabled: true, repeatMode: "all" });
    state.restoreQueue({
      queueTrackIds: ["a", "b", "c", "ghost"], queueIndex: 2,
      contextTrackIds: ["a", "b", "c", "ghost"], currentTrackId: "c",
      context: { type: "library", label: "Library" }, positionMs: 0,
    });
    await state.startTrack("c");
    engine.finish();
    const next = usePlaybackStore.getState();
    expect(next.queueIndex).toBe(1);
    expect(next.currentTrackId).not.toBe("c");
    expect(next.queueTrackIds[0]).toBe("c");
    expect(next.queueTrackIds.slice(1).sort()).toEqual(["a", "b", "c"]);
    await waitForStore(() => usePlaybackStore.getState().status === "ready");
  });

  it("pauses at the end before repeat-one and uses an absolute deadline on wake", async () => {
    const state = usePlaybackStore.getState();
    usePlaybackStore.setState({ repeatMode: "one" });
    state.playContext(["a", "b"], 0, { type: "library", label: "L" });
    await waitForStore(() => usePlaybackStore.getState().status === "ready");
    state.setSleepTimer("track");
    engine.seekSec(120);
    engine.finish();
    expect(engine.time).toBe(120);
    expect(engine.playing).toBe(false);
    expect(usePlaybackStore.getState().sleepTimer).toBeNull();

    const clock = vi.spyOn(Date, "now").mockReturnValue(1000);
    try {
      state.play();
      state.setSleepTimer(15);
      clock.mockReturnValue(901_001);
      state.reconcileAfterWake();
      expect(engine.playing).toBe(false);
      expect(usePlaybackStore.getState().queueTrackIds).toEqual(["a", "b"]);
      expect(usePlaybackStore.getState().sleepTimer).toBeNull();
    } finally {
      clock.mockRestore();
      state.setSleepTimer(null);
    }
  });

  it("consumes an ended source once when wake races the delayed ended event", async () => {
    const state = usePlaybackStore.getState();
    state.playContext(["a", "b", "c"], 0, { type: "library", label: "L" });
    await waitForStore(() => usePlaybackStore.getState().status === "ready");
    engine.element = document.createElement("audio");
    engine.element.setAttribute("src", "blob:a");
    Object.defineProperty(engine.element, "ended", { configurable: true, value: true });
    state.reconcileAfterWake();
    state.handleEngineEnded();
    expect(usePlaybackStore.getState().currentTrackId).toBe("b");
    engine.element = null;
    await waitForStore(() => usePlaybackStore.getState().status === "ready");
    expect(usePlaybackStore.getState().queueIndex).toBe(1);
  });

  it("calls play synchronously on consecutive playlist repeat-all handoffs", async () => {
    const resolveSource = vi.fn(async (track: Track) => ({ ok: true as const, url: `blob:${track.id}`, release: () => undefined }));
    bindPlaybackHelpers({ resolveSource });
    usePlaybackStore.setState({ repeatMode: "all" });
    usePlaybackStore.getState().playContext(["a", "b"], 1, { type: "playlist", label: "Playlist" });
    await waitForStore(() => engine.playing);
    for (const [index, next] of ["a", "b", "a"].entries()) {
      await waitForStore(() => resolveSource.mock.calls.length === index + 2);
      engine.playing = false;
      engine.finish();
      expect(engine.src).toBe(`blob:${next}`);
      expect(engine.playing).toBe(true);
      expect(usePlaybackStore.getState().currentTrackId).toBe(next);
    }
  });

  it("discards a stale preparation after a queue edit without revoking the active source", async () => {
    const releaseA = vi.fn(() => expect(engine.src).toBe("blob:c"));
    const releaseB = vi.fn();
    let finishB: () => void = () => undefined;
    const slowB = new Promise<void>((resolve) => { finishB = resolve; });
    const resolveSource = vi.fn(async (track: Track) => {
      if (track.id === "b") await slowB;
      return { ok: true as const, url: `blob:${track.id}`, release: track.id === "a" ? releaseA : track.id === "b" ? releaseB : () => undefined };
    });
    bindPlaybackHelpers({ resolveSource });
    usePlaybackStore.getState().playContext(["a", "b", "c"], 0, { type: "library", label: "L" });
    await waitForStore(() => resolveSource.mock.calls.some(([track]) => track.id === "b"));
    usePlaybackStore.getState().removeFromQueue(1);
    await waitForStore(() => resolveSource.mock.calls.some(([track]) => track.id === "c"));
    finishB();
    await waitForStore(() => releaseB.mock.calls.length === 1);
    expect(releaseA).not.toHaveBeenCalled();
    engine.finish();
    expect(engine.src).toBe("blob:c");
    expect(releaseA).toHaveBeenCalledOnce();
  });

  it("prepares the next track from the shuffled order", async () => {
    const resolveSource = vi.fn(async (track: Track) => ({ ok: true as const, url: `blob:${track.id}`, release: () => undefined }));
    bindPlaybackHelpers({ resolveSource });
    usePlaybackStore.setState({ shuffleEnabled: true });
    usePlaybackStore.getState().playContext(["a", "b", "c"], 2, { type: "library", label: "L" });
    await waitForStore(() => resolveSource.mock.calls.length === 2);
    const state = usePlaybackStore.getState();
    const nextTrack = state.queueTrackIds[1];
    expect(state.currentTrackId).toBe("c");
    engine.finish();
    expect(usePlaybackStore.getState().currentTrackId).toBe(nextTrack);
    expect(engine.src).toBe(`blob:${nextTrack}`);
  });

  it("invalidates prepared bytes when the queued track's source changes", async () => {
    const releaseOld = vi.fn();
    const resolveSource = vi.fn(async (track: Track) => ({
      ok: true as const,
      url: track.objectKey ? "https://r2.test/signed" : `blob:${track.id}`,
      release: track.id === "b" && !track.objectKey ? releaseOld : () => undefined,
    }));
    bindPlaybackHelpers({ resolveSource });
    usePlaybackStore.getState().playContext(["a", "b"], 0, { type: "library", label: "L" });
    await waitForStore(() => resolveSource.mock.calls.length === 2);
    tracks[1] = { ...tracks[1], accessMode: "cloud", objectKey: "cloud-b" };
    refreshPreparedTrack(tracks);
    expect(releaseOld).toHaveBeenCalledOnce();
    await waitForStore(() => resolveSource.mock.calls.length === 3);
    engine.finish();
    expect(engine.src).toBe("https://r2.test/signed");
  });

  it("keeps the selected track ready for a manual resume if automatic playback is blocked", async () => {
    const resolveSource = vi.fn(async (track: Track) => ({ ok: true as const, url: `blob:${track.id}`, release: () => undefined }));
    bindPlaybackHelpers({ resolveSource });
    usePlaybackStore.getState().playContext(["a", "b"], 0, { type: "library", label: "L" });
    await waitForStore(() => resolveSource.mock.calls.length === 2);
    engine.playError = new AutoplayBlockedError();
    engine.finish();
    await waitForStore(() => usePlaybackStore.getState().autoplayBlocked);
    expect(usePlaybackStore.getState()).toMatchObject({ currentTrackId: "b", status: "ready", isPlaying: false });
    engine.playError = null;
    usePlaybackStore.getState().play();
    await waitForStore(() => usePlaybackStore.getState().isPlaying);
    expect(resolveSource).toHaveBeenCalledTimes(2);
  });

  it("honors pause and ignores another ended event while a fallback source is pending", async () => {
    let finishB: () => void = () => undefined;
    const slowB = new Promise<void>((resolve) => { finishB = resolve; });
    bindPlaybackHelpers({
      resolveSource: async (track, options) => {
        if (options?.prepare) return { ok: false, reason: "missing", detail: "Not ready" };
        if (track.id === "b") await slowB;
        return { ok: true, url: `blob:${track.id}`, release: () => undefined };
      },
    });
    usePlaybackStore.getState().playContext(["a", "b", "c"], 0, { type: "library", label: "L" });
    await waitForStore(() => usePlaybackStore.getState().isPlaying);
    engine.finish();
    engine.finish();
    usePlaybackStore.getState().pause();
    finishB();
    await waitForStore(() => usePlaybackStore.getState().status === "ready");
    expect(usePlaybackStore.getState().currentTrackId).toBe("b");
    expect(engine.src).toBe("blob:b");
    expect(engine.playing).toBe(false);
    usePlaybackStore.getState().play();
    await waitForStore(() => usePlaybackStore.getState().isPlaying);
    expect(engine.src).toBe("blob:b");
  });

  it("lands the stored position on the true final time when the queue ends", async () => {
    usePlaybackStore.getState().playContext(["a"], 0, { type: "library", label: "L" });
    await waitForStore(() => usePlaybackStore.getState().status === "ready");
    engine.element = {} as HTMLAudioElement; // syncFromEngine reads the element
    // The last timeupdate before end may lag; engine reaches ~duration.
    usePlaybackStore.setState({ currentTimeMs: 110000 });
    engine.time = 120;
    engine.finish();
    await Promise.resolve();
    expect(usePlaybackStore.getState().status).toBe("ended");
    expect(usePlaybackStore.getState().isPlaying).toBe(false);
    expect(usePlaybackStore.getState().currentTimeMs).toBe(120000);
  });

  it("previous seeks to start when far into the track, otherwise goes back", async () => {
    usePlaybackStore.getState().playContext(["a", "b"], 1, { type: "library", label: "L" });
    await waitForStore(() => usePlaybackStore.getState().status === "ready" && usePlaybackStore.getState().currentTrackId === "b");
    engine.seekSec(10); // 10s in
    usePlaybackStore.getState().previous();
    expect(usePlaybackStore.getState().currentTrackId).toBe("b");
    expect(usePlaybackStore.getState().currentTimeMs).toBe(0);

    engine.seekSec(1);
    usePlaybackStore.getState().previous();
    await waitForStore(() => usePlaybackStore.getState().currentTrackId === "a" && usePlaybackStore.getState().status === "ready");
  });

  it("shuffle pins the current track and un-shuffle restores context order", async () => {
    usePlaybackStore.getState().playContext(["a", "b", "c"], 1, { type: "library", label: "L" });
    await waitForStore(() => usePlaybackStore.getState().currentTrackId === "b");

    usePlaybackStore.getState().toggleShuffle();
    const shuffled = usePlaybackStore.getState();
    expect(shuffled.shuffleEnabled).toBe(true);
    expect(shuffled.queueTrackIds[0]).toBe("b");
    expect(new Set(shuffled.queueTrackIds).size).toBe(3);

    usePlaybackStore.getState().toggleShuffle();
    const restored = usePlaybackStore.getState();
    expect(restored.shuffleEnabled).toBe(false);
    expect(restored.queueTrackIds).toEqual(["a", "b", "c"]);
    expect(restored.queueIndex).toBe(1);
  });

  it("play next and queue edits keep the current track stable", async () => {
    usePlaybackStore.getState().playContext(["a", "c"], 0, { type: "library", label: "L" });
    await waitForStore(() => usePlaybackStore.getState().currentTrackId === "a");

    usePlaybackStore.getState().playNext("b");
    expect(usePlaybackStore.getState().queueTrackIds).toEqual(["a", "b", "c"]);

    usePlaybackStore.getState().enqueue("x");
    expect(usePlaybackStore.getState().queueTrackIds).toEqual(["a", "b", "c", "x"]);

    usePlaybackStore.getState().removeFromQueue(2);
    expect(usePlaybackStore.getState().queueTrackIds).toEqual(["a", "b", "x"]);
    expect(usePlaybackStore.getState().queueIndex).toBe(0);
  });

  it("missing source marks the track and surfaces a recoverable error", async () => {
    usePlaybackStore.getState().playContext(["a", "ghost"], 0, { type: "library", label: "L" });
    await waitForStore(() => usePlaybackStore.getState().status === "ready");
    usePlaybackStore.getState().next(true);
    await waitForStore(() => usePlaybackStore.getState().status === "error");
    const state = usePlaybackStore.getState();
    expect(state.currentTrackId).toBe("ghost");
    expect(state.error?.action).toBe("relink");
    expect(state.isPlaying).toBe(false);
    // The store should mark the track unavailable for the library view.
    expect((await repository.getTrack("ghost"))?.availability).toBe("missing");
  });

  it("engine decode failures set an error state without throwing", async () => {
    usePlaybackStore.getState().playContext(["a"], 0, { type: "library", label: "L" });
    await waitForStore(() => usePlaybackStore.getState().status === "ready");
    engine.fail(3);
    const state = usePlaybackStore.getState();
    expect(state.status).toBe("error");
    expect(state.isPlaying).toBe(false);
    expect(state.error?.detail).toContain("decode");
  });

  it("play after a permission error re-attempts the same track instead of a stale source", async () => {
    let attempts = 0;
    bindPlaybackHelpers({
      resolveSource: async (_track, options) => {
        if (options?.prepare) return { ok: false, reason: "missing", detail: "Not ready" };
        attempts += 1;
        if (attempts === 1) {
          return { ok: false as const, reason: "permission-required" as const, detail: "needs permission again" };
        }
        return { ok: true as const, url: "blob:test-retry", release: () => undefined };
      },
    });

    usePlaybackStore.getState().playContext(["a", "b"], 0, { type: "library", label: "L" });
    await waitForStore(() => usePlaybackStore.getState().status === "error");

    const errored = usePlaybackStore.getState();
    expect(errored.error?.action).toBe("grant-permission");
    expect(errored.isPlaying).toBe(false);
    expect(errored.currentTrackId).toBe("a");
    expect(engine.src).toBeNull(); // no stale source was ever handed to the engine

    usePlaybackStore.getState().play();
    await waitForStore(() => usePlaybackStore.getState().status === "ready" && usePlaybackStore.getState().isPlaying);

    expect(attempts).toBe(2); // the failed track was retried, not skipped or faked
    expect(usePlaybackStore.getState().currentTrackId).toBe("a");
    expect(engine.src).toBe("blob:test-retry");
  });

  it("play during a non-recoverable error re-attempts resolution but never plays a stale source", async () => {
    let attempts = 0;
    bindPlaybackHelpers({
      resolveSource: async () => {
        attempts += 1;
        return { ok: false as const, reason: "missing" as const, detail: "file gone" };
      },
    });
    usePlaybackStore.getState().playContext(["a"], 0, { type: "library", label: "L" });
    await waitForStore(() => usePlaybackStore.getState().status === "error");
    expect(usePlaybackStore.getState().error?.action).toBe("relink");
    expect(attempts).toBe(1);

    engine.src = "blob:stale-leftover";
    engine.playing = false;
    usePlaybackStore.getState().play();
    await waitForStore(() => attempts === 2);
    expect(usePlaybackStore.getState().isPlaying).toBe(false);
    expect(usePlaybackStore.getState().status).toBe("error");
    // The engine was never told to play the stale source.
    expect(engine.playing).toBe(false);
    expect(engine.src).toBe("blob:stale-leftover");
  });

  it("syncFromEngine corrects store drift from the audio clock (tab-return resync)", () => {
    usePlaybackStore.setState({ currentTrackId: "a", status: "ready", currentTimeMs: 10000, durationMs: 120000 });
    engine.element = {} as HTMLAudioElement; // pretend the media element exists
    // Audio kept playing in a hidden tab: engine at 42.5s, store stuck at 10s.
    engine.time = 42.5;
    usePlaybackStore.getState().syncFromEngine();
    expect(usePlaybackStore.getState().currentTimeMs).toBe(42500);

    // Small drift (<750ms) is left alone — timeupdate stays authoritative.
    engine.time = 43.1;
    usePlaybackStore.getState().syncFromEngine();
    expect(usePlaybackStore.getState().currentTimeMs).toBe(42500);

    // No-ops when nothing is loaded.
    usePlaybackStore.setState({ currentTrackId: null, status: "idle" });
    engine.time = 99;
    usePlaybackStore.getState().syncFromEngine();
    expect(usePlaybackStore.getState().currentTimeMs).toBe(42500);
  });

  it("restores a saved queue without starting audio; the next play resumes", async () => {    usePlaybackStore.getState().restoreQueue({
      queueTrackIds: ["a", "b"],
      queueIndex: 1,
      contextTrackIds: ["a", "b"],
      context: { type: "library", label: "L" },
      currentTrackId: "b",
      positionMs: 42000,
    });
    let state = usePlaybackStore.getState();
    expect(state.currentTrackId).toBe("b");
    expect(state.isPlaying).toBe(false);
    expect(state.currentTimeMs).toBe(42000);
    expect(engine.src).toBeNull();

    usePlaybackStore.getState().play();
    await waitForStore(() => usePlaybackStore.getState().isPlaying);
    state = usePlaybackStore.getState();
    expect(state.currentTrackId).toBe("b");
    // The engine received the resume seek once duration was known.
    expect(usePlaybackStore.getState().currentTimeMs).toBeGreaterThanOrEqual(42000);
  });

  it("does not mark playback failed for an aborted load (code 1)", async () => {
    usePlaybackStore.getState().playContext(["a"], 0, { type: "library", label: "L" });
    await waitForStore(() => usePlaybackStore.getState().isPlaying);

    engine.fail(1);
    const state = usePlaybackStore.getState();
    expect(state.status).toBe("ready");
    expect(state.error).toBeNull();
    expect(state.isPlaying).toBe(true);
  });

  it("ignores a stale media error that fires while the next track is resolving", async () => {
    usePlaybackStore.getState().playContext(["a"], 0, { type: "library", label: "L" });
    await waitForStore(() => usePlaybackStore.getState().isPlaying);

    // startTrack("b") bumps the accepted generation synchronously, then
    // awaits resolution. An error from the still-loaded "a" source fires
    // inside that window and must not touch the new attempt.
    void usePlaybackStore.getState().startTrack("b", { autoplay: true });
    engine.fail(2);

    await waitForStore(() => usePlaybackStore.getState().currentTrackId === "b" && usePlaybackStore.getState().isPlaying);
    const state = usePlaybackStore.getState();
    expect(state.error).toBeNull();
    expect(state.status).toBe("ready");
    expect(engine.src).toContain("blob:");
  });

  it("ignores an error event from a superseded source generation", async () => {
    usePlaybackStore.getState().playContext(["a", "b"], 0, { type: "library", label: "L" });
    await waitForStore(() => usePlaybackStore.getState().isPlaying);
    usePlaybackStore.getState().next(true);
    await waitForStore(() => usePlaybackStore.getState().currentTrackId === "b" && usePlaybackStore.getState().isPlaying);
    const acceptedGeneration = engine.sourceGeneration;

    // An event stamped with the previous source's generation (as if the old
    // resource failed late) must not affect the current track.
    engine.sourceGen = acceptedGeneration - 1;
    engine.fail(3);
    engine.sourceGen = acceptedGeneration;

    const state = usePlaybackStore.getState();
    expect(state.error).toBeNull();
    expect(state.status).toBe("ready");
    expect(state.isPlaying).toBe(true);
  });

  it("still reports genuine decode and network errors on the active source", async () => {
    usePlaybackStore.getState().playContext(["a"], 0, { type: "library", label: "L" });
    await waitForStore(() => usePlaybackStore.getState().isPlaying);

    engine.fail(3);
    let state = usePlaybackStore.getState();
    expect(state.status).toBe("error");
    expect(state.isPlaying).toBe(false);
    expect(state.error?.title).toContain("Decod");

    usePlaybackStore.getState().clearError();
    usePlaybackStore.setState({ status: "ready" });
    engine.fail(2);
    state = usePlaybackStore.getState();
    expect(state.status).toBe("error");
    expect(state.error).not.toBeNull();
  });

  it("does not surface a playback error when play() is interrupted (AbortError)", async () => {
    usePlaybackStore.getState().playContext(["a"], 0, { type: "library", label: "L" });
    await waitForStore(() => usePlaybackStore.getState().isPlaying);

    // Start track b, then pause() interrupts the in-flight play() request.
    engine.playError = new DOMException("The play() request was interrupted", "AbortError");
    void usePlaybackStore.getState().startTrack("b", { autoplay: true });
    await waitForStore(() => usePlaybackStore.getState().currentTrackId === "b");
    engine.playError = null;
    await waitForStore(() => usePlaybackStore.getState().status !== "loading");

    const state = usePlaybackStore.getState();
    expect(state.status).toBe("ready");
    expect(state.error).toBeNull();
  });

  it("ignores stale track resolution during rapid skips and revokes its object URL", async () => {
    let finishStaleResolution: (() => void) | null = null;
    let staleUrlReleased = false;

    bindPlaybackHelpers({
      resolveSource: async (track) => {
        if (track.id === "a") {
          await new Promise<void>((resolve) => {
            finishStaleResolution = resolve;
          });
          return {
            ok: true as const,
            url: "blob:stale-a",
            release: () => {
              staleUrlReleased = true;
            },
          };
        }
        return {
          ok: true as const,
          url: `blob:fresh-${track.id}`,
          release: () => undefined,
        };
      },
    });

    // Start track "a" (slow resolution), then skip to "b" and "c" before "a" finishes.
    usePlaybackStore.getState().playContext(["a", "b", "c"], 0, { type: "library", label: "L" });
    await new Promise((r) => setTimeout(r, 5));
    usePlaybackStore.getState().next(true);
    usePlaybackStore.getState().next(true);

    await waitForStore(() => usePlaybackStore.getState().currentTrackId === "c" && usePlaybackStore.getState().isPlaying);
    expect(engine.src).toBe("blob:fresh-c");

    // Now the stale resolution for "a" completes late: it must be ignored and its URL released.
    expect(finishStaleResolution).not.toBeNull();
    finishStaleResolution!();
    await new Promise((r) => setTimeout(r, 10));

    expect(staleUrlReleased).toBe(true);
    expect(usePlaybackStore.getState().currentTrackId).toBe("c");
    expect(engine.src).toBe("blob:fresh-c");
  });

  it("revokes previous object URLs without leaks across 10 rapid skips", async () => {
    resetPlaybackRuntime();
    resetObjectUrlStats();
    const tenTracks: Track[] = [];
    for (let i = 0; i < 11; i++) {
      const t = makeTrack({ id: `rapid-${i}`, title: `Rapid ${i}` });
      tenTracks.push(t);
      tracks.push(t);
      await repository.putAudioBlob(t.id, new Blob(["audio-bytes"]));
    }
    await repository.putTracks(tenTracks);

    usePlaybackStore.getState().playContext(
      tenTracks.map((t) => t.id),
      0,
      { type: "library", label: "L" },
    );
    await waitForStore(() => usePlaybackStore.getState().currentTrackId === "rapid-0" && usePlaybackStore.getState().isPlaying);

    for (let i = 0; i < 10; i++) {
      usePlaybackStore.getState().next(true);
    }

    await waitForStore(() => usePlaybackStore.getState().currentTrackId === "rapid-10" && usePlaybackStore.getState().isPlaying);
    const stats = getObjectUrlStats();
    expect(usePlaybackStore.getState().currentTrackId).toBe("rapid-10");
    expect(usePlaybackStore.getState().status).toBe("ready");
    expect(stats.active).toBe(1);
    expect(stats.created - stats.revoked).toBe(1);
  });

  it("records opt-in accelerated playback switching and seeking stress", async () => {
    if (process.env.GMUSIC_BENCH !== "1") return;
    resetPlaybackRuntime();
    resetObjectUrlStats();
    const stressTracks: Track[] = [];
    for (let index = 0; index < 100; index += 1) {
      const track = makeTrack({ id: `stress-${index}`, title: `Stress ${index}` });
      stressTracks.push(track);
      tracks.push(track);
      await repository.putAudioBlob(track.id, new Blob([`audio-${index}`]));
    }
    await repository.putTracks(stressTracks);

    const samples: number[] = [];
    for (let run = 0; run < 10; run += 1) {
      const started = performance.now();
      usePlaybackStore.getState().playContext(
        stressTracks.map((track) => track.id),
        0,
        { type: "library", label: "Stress" },
      );
      await waitForStore(() => usePlaybackStore.getState().isPlaying);
      for (let index = 1; index < stressTracks.length; index += 1) {
        await usePlaybackStore.getState().startTrack(stressTracks[index].id, {
          autoplay: true,
          queueIndex: index,
          coalesce: false,
        });
        usePlaybackStore.getState().seek((index % 100) * 1000);
      }
      samples.push(performance.now() - started);
    }

    const sorted = [...samples].sort((a, b) => a - b);
    const stats = getObjectUrlStats();
    expect(stats.active).toBe(1);
    expect(document.querySelectorAll("audio").length).toBeLessThanOrEqual(1);
    writeFileSync(
      process.env.GMUSIC_BENCH_OUTPUT!,
      JSON.stringify(
        {
          scope: "Accelerated jsdom/store stress: 10 runs x 100 stored-copy starts with repeated seeks. Excludes audible decoding, WebView2, wall-clock playback duration, and process-tree memory.",
          samples_ms: samples,
          p50_ms: sorted[Math.ceil(samples.length * 0.5) - 1],
          p95_ms: sorted[Math.ceil(samples.length * 0.95) - 1],
          object_urls: stats,
          audio_elements: document.querySelectorAll("audio").length,
        },
        null,
        2,
      ),
      { flag: "wx" },
    );
  }, 120000);
});

function waitForStore(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const check = () => {
      if (predicate()) {
        resolve();
        return;
      }
      if (Date.now() - started > timeoutMs) {
        reject(new Error("Store condition not met in time"));
        return;
      }
      setTimeout(check, 10);
    };
    check();
  });
}
