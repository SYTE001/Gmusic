export interface Snapshot {
  id: string | null;
  generation: number;
  title: string;
  artist: string;
  art?: string;
  playing: boolean;
  playable: boolean;
  queued: boolean;
  seekable: boolean;
  duration: number;
  position: number;
}

export const emptySnapshot: Snapshot = {
  id: null, generation: 0, title: "Nothing playing", artist: "Pick a song to begin",
  playing: false, playable: false, queued: false, seekable: false, duration: 0, position: 0,
};

export type Action =
  | { type: "ready" | "toggle" | "previous" | "next" | "close" | "failed" }
  | { type: "progress"; enabled: boolean }
  | { type: "seek"; id: string | null; generation: number; position: number };

export type Send = (action: Action) => void;
