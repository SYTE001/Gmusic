import { expect, it, vi } from "vitest";
import type { AudioEngine } from "../../services/audio/engine";
import { usePlaybackStore } from "../../stores/playbackStore";
import { playbackBridge } from "./playback";
import type { Snapshot } from "./protocol";

const art = vi.hoisted(() => ({ update: (() => {}) as (url?: string) => void }));
vi.mock("../../services/artwork/artworkCache", () => ({
  getArtworkUrl: () => undefined,
  loadArtworkUrl: async () => undefined,
  subscribeArtwork: (_id: string, update: typeof art.update) => { art.update = update; return () => {}; },
}));

it("reads the latest snapshot, gates position and rejects stale or unseekable input", () => {
  const original = usePlaybackStore.getState();
  const element = document.createElement("audio");
  const ranges = { length: 1, start: () => 0, end: () => 10 };
  Object.defineProperty(element, "seekable", { value: ranges });
  const engine = { element, sourceGeneration: 4 } as AudioEngine;
  const seek = vi.fn();
  const next = vi.fn();
  const previous = vi.fn();
  const togglePlay = vi.fn();
  const post = vi.fn<(message: Partial<Snapshot>) => void>();
  const bridge = playbackBridge(post);
  try {
    usePlaybackStore.setState({ engine, currentTrackId: "late", queueTrackIds: ["late"], status: "ready",
      durationMs: 10000, currentTimeMs: 100, seek, next, previous, togglePlay });
    expect(post).not.toHaveBeenCalled();
    bridge.handle({ type: "ready" });
    expect(post.mock.calls[0][0]).toMatchObject({
      id: "late", position: 100, seekable: true, title: "Untitled track", artist: "Unknown artist",
    });
    usePlaybackStore.setState({ currentTimeMs: 250 });
    expect(post).toHaveBeenCalledTimes(1);
    bridge.handle({ type: "progress", enabled: true });
    usePlaybackStore.setState({ currentTimeMs: 1250 });
    expect(post).toHaveBeenLastCalledWith({ position: 1250 });
    bridge.handle({ type: "toggle" });
    bridge.handle({ type: "previous" });
    bridge.handle({ type: "next" });
    expect(togglePlay).toHaveBeenCalledOnce();
    expect(previous).toHaveBeenCalledOnce();
    expect(next.mock.calls).toEqual([[true]]);
    const action = { type: "seek", id: "late", generation: 4, position: 11000 } as const;
    bridge.handle(action);
    bridge.handle({ ...action, generation: 3 });
    ranges.length = 0;
    bridge.handle(action);
    ranges.length = 1;
    usePlaybackStore.setState({ currentTrackId: "new" });
    bridge.handle(action);
    expect(seek.mock.calls).toEqual([[10000]]);
    expect(post.mock.calls.some(([s]) => s.id === "new")).toBe(true);
  } finally {
    bridge.dispose();
    post.mockClear();
    usePlaybackStore.setState(original, true);
    expect(post).not.toHaveBeenCalled();
  }
});

it("does not clear a cover while its replacement loads", () => {
  const original = usePlaybackStore.getState();
  const post = vi.fn();
  const bridge = playbackBridge(post);
  try {
    usePlaybackStore.setState({ currentTrackId: "one" });
    bridge.handle({ type: "ready" });
    post.mockClear();
    art.update("blob:replacement");
    expect(post).not.toHaveBeenCalled();
    usePlaybackStore.setState({ currentTrackId: "two" });
    expect(post).toHaveBeenLastCalledWith(expect.objectContaining({ id: "two", art: undefined }));
  } finally {
    bridge.dispose();
    usePlaybackStore.setState(original, true);
  }
});
