import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";

import { usePlaybackStore } from "../../stores/playbackStore";
import { useVisualModeStore } from "./visualMode";

import { usePrefersReducedMotion } from "../../hooks/usePrefersReducedMotion";
import { WarpEngine } from "./warp-background";

// ---------------------------------------------------------------------------
// Util kecil
// ---------------------------------------------------------------------------

export function cn(...parts: Array<string | false | null | undefined>) {
  return parts.filter(Boolean).join(" ");
}

export function isWindowVisible(): boolean {
  return (
    typeof document === "undefined" || document.visibilityState !== "hidden"
  );
}

function onWindowVisibilityChange(
  callback: (visible: boolean) => void,
): () => void {
  const handler = () => callback(isWindowVisible());
  document.addEventListener("visibilitychange", handler);
  window.addEventListener("focus", handler);
  return () => {
    document.removeEventListener("visibilitychange", handler);
    window.removeEventListener("focus", handler);
  };
}

const prefersReducedMotion = () =>
  typeof window !== "undefined" &&
  window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

// ===========================================================================
// 1. APPEARANCE — mode visual + tema
// ===========================================================================

/** Ambient jalan kalau mode bukan "lite". */
export const useAmbientEnabled = () =>
  useVisualModeStore((s) => s.mode !== "lite");
/** Warp background jalan kalau mode bukan "lite". */
export const useWarpEnabled = () =>
  useVisualModeStore((s) => s.mode !== "lite");
/** Fade tepi lirik jalan kalau mode bukan "lite". */
export const useLyricsEdgeFade = () =>
  useVisualModeStore((s) => s.mode !== "lite");
/** Blur tepi lirik hanya di mode "full". */
export const useLyricsEdgeBlur = () =>
  useVisualModeStore((s) => s.mode === "full");
/** Blur kaca hanya di mode "full". */
export const useGlassBlur = () =>
  useVisualModeStore((s) => s.mode === "full");

const FILL_DARKEN = 0.38;
const FADE_MS = 380;
const HIDDEN_LAYER_ID = -1;

const COVER_FADE =
  "linear-gradient(to bottom, rgba(0, 0, 0, 1) 0%, rgba(0, 0, 0, 0.9) 45%, rgba(0, 0, 0, 0) 100%)";

function sampleBottomColor(img: HTMLImageElement): string | null {
  const canvas = document.createElement("canvas");
  canvas.width = 16;
  canvas.height = 1;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx || !img.naturalWidth || !img.naturalHeight) return null;
  const stripHeight = Math.max(1, img.naturalHeight * 0.08);
  try {
    ctx.drawImage(
      img,
      0,
      img.naturalHeight - stripHeight,
      img.naturalWidth,
      stripHeight,
      0,
      0,
      16,
      1,
    );
    const data = ctx.getImageData(0, 0, 16, 1).data;
    let r = 0;
    let g = 0;
    let b = 0;
    for (let i = 0; i < data.length; i += 4) {
      r += data[i];
      g += data[i + 1];
      b += data[i + 2];
    }
    const n = data.length / 4;
    const tone = (v: number) => Math.round((v / n) * FILL_DARKEN);
    return `${tone(r)}, ${tone(g)}, ${tone(b)}`;
  } catch {
    return null;
  }
}

interface Layer {
  id: number;
  src: string;
}

let nextLayerId = 1;

export interface PageCoverBackdropProps {
  coverSrc: string | null;
  coverCrossOrigin?: "anonymous";
  isDark?: boolean;
  /** blur radius px */
  blur?: number;
  /** penggelap tambahan di atas cover, 0..1 */
  dim?: number;
}

/**
 * Cover yang di-blur di belakang halaman. Ganti cover = crossfade:
 * layer lama tetap di bawah sampai layer baru termuat dan fade-in di atas.
 * Warna dasar halaman diambil dari strip bawah cover (rata-rata 16x1,
 * digelapkan x0.38).
 */
function PageCoverBackdropComponent({
  coverSrc,
  coverCrossOrigin = "anonymous",
  isDark = true,
  blur = 56,
  dim = 0.22,
}: PageCoverBackdropProps) {
  const [layers, setLayers] = useState<Layer[]>(() =>
    coverSrc ? [{ id: nextLayerId++, src: coverSrc }] : [],
  );
  const [loadedIds, setLoadedIds] = useState<Set<number>>(() => new Set());
  const [visibleId, setVisibleId] = useState<number | null>(null);
  const [bottomRgb, setBottomRgb] = useState<string | null>(null);
  const [opaqueSrc, setOpaqueSrc] = useState<string | null>(null);
  const cleanupTimerRef = useRef<number | null>(null);
  const coverSrcRef = useRef(coverSrc);
  coverSrcRef.current = coverSrc;
  const layersRef = useRef(layers);
  layersRef.current = layers;
  const loadedIdsRef = useRef(loadedIds);
  loadedIdsRef.current = loadedIds;
  useEffect(() => {
    if (bottomRgb && coverSrc) document.body.style.setProperty("--gm-cover-strip", `rgb(${bottomRgb})`);
    return () => { document.body.style.removeProperty("--gm-cover-strip"); };
  }, [bottomRgb, coverSrc]);
  const opacity = isDark ? 0.6 : 0.45;

  useEffect(() => {
    if (!coverSrc) {
      setVisibleId(HIDDEN_LAYER_ID);
      if (cleanupTimerRef.current) window.clearTimeout(cleanupTimerRef.current);
      cleanupTimerRef.current = window.setTimeout(() => {
        cleanupTimerRef.current = null;
        setLayers([]);
        setLoadedIds(new Set());
      }, FADE_MS + 60);
      return;
    }
    if (cleanupTimerRef.current) window.clearTimeout(cleanupTimerRef.current);
    const current = layersRef.current;
    const top = current[current.length - 1];
    if (top && top.src === coverSrc) {
      if (loadedIdsRef.current.has(top.id)) {
        if (cleanupTimerRef.current)
          window.clearTimeout(cleanupTimerRef.current);
        cleanupTimerRef.current = null;
        setVisibleId(top.id);
      }
      return;
    }
    setLayers((prev) => [
      ...prev.filter(layer => loadedIdsRef.current.has(layer.id)).slice(-1),
      { id: nextLayerId++, src: coverSrc },
    ]);
  }, [coverSrc]);

  useEffect(() => {
    return () => {
      if (cleanupTimerRef.current) window.clearTimeout(cleanupTimerRef.current);
    };
  }, []);

  const handleLoad = (layer: Layer, img: HTMLImageElement) => {
    setLoadedIds((prev) => {
      if (prev.has(layer.id)) return prev;
      const next = new Set(prev);
      next.add(layer.id);
      return next;
    });
    const isTop = layers[layers.length - 1]?.id === layer.id;
    if (!isTop || coverSrcRef.current !== layer.src) return;
    setBottomRgb(sampleBottomColor(img));
    setVisibleId(layer.id);
    if (cleanupTimerRef.current) window.clearTimeout(cleanupTimerRef.current);
    cleanupTimerRef.current = window.setTimeout(() => {
      cleanupTimerRef.current = null;
      setLayers((prev) => prev.filter((l) => l.id === layer.id));
      setLoadedIds((prev) => {
        const next = new Set<number>();
        if (prev.has(layer.id)) next.add(layer.id);
        return next;
      });
    }, FADE_MS + 60);
  };

  return (
    <div
      className="cover-backdrop"
      style={{
        backgroundColor:
          bottomRgb && visibleId !== HIDDEN_LAYER_ID
            ? `rgba(${bottomRgb}, ${isDark ? 0.9 : 0.35})`
            : "transparent",
        transition: `background-color ${FADE_MS}ms ease-out`,
      }}
      aria-hidden="true"
    >
      <div
        className="cover-backdrop-top"
        style={{ maskImage: COVER_FADE, WebkitMaskImage: COVER_FADE }}
      >
        {layers.map((layer) => (
          <img
            key={layer.id}
            src={layer.src}
            alt=""
            crossOrigin={
              coverCrossOrigin && opaqueSrc !== layer.src
                ? coverCrossOrigin
                : undefined
            }
            draggable={false}
            decoding="async"
            onLoad={(e) => handleLoad(layer, e.currentTarget)}
            onError={() => {
              if (coverSrcRef.current !== layer.src) return;
              if (coverCrossOrigin && opaqueSrc !== layer.src) {
                setOpaqueSrc(layer.src);
                return;
              }
              setVisibleId(HIDDEN_LAYER_ID);
              setBottomRgb(null);
              setLayers([]);
              setLoadedIds(new Set());
            }}
            className="cover-layer"
            style={{
              filter: `blur(${blur}px) saturate(130%)`,
              transform: "scale(1.1)",
              opacity:
                loadedIds.has(layer.id) &&
                (visibleId === null || visibleId === layer.id)
                  ? opacity
                  : 0,
              transition: `opacity ${FADE_MS}ms ease-out`,
            }}
          />
        ))}
        {isDark && dim > 0 && (
          <div
            className="cover-dim"
            style={{ backgroundColor: `rgba(0, 0, 0, ${dim})` }}
          />
        )}
      </div>
      {!isDark && visibleId !== HIDDEN_LAYER_ID && (
        <div className="cover-light-veil" />
      )}
    </div>
  );
}

export const PageCoverBackdrop = memo(PageCoverBackdropComponent);

export const AMBIENT_FADE_MS = 700;
const STATE_INTERVAL_MS = 250;
const DEFAULT_SCALE = 0.5;
const DEFAULT_BLUR_PX = 1.5;

export interface AmbientPlaybackState {
  playing: boolean;
  positionMs: number;
  energy?: number;
}

/** Script ambient: fungsi setup(canvas, info) -> effect { frame, fps?, ... }.
 *  Di dalam worker, script memanggil ambient(setup). */
export type AmbientScriptLoader = (
  trackId: string,
) => Promise<string | null>;

const scriptCache = new Map<string, string | null>();
const scriptInFlight = new Map<string, Promise<string | null>>();

export function cachedAmbientScript(
  trackId: string,
): string | null | undefined {
  return scriptCache.get(trackId);
}

export function loadAmbientScript(
  trackId: string,
  loader?: AmbientScriptLoader,
): Promise<string | null> {
  if (!loader) return Promise.resolve(null);
  if (!trackId) return Promise.resolve(null);
  if (scriptCache.has(trackId))
    return Promise.resolve(scriptCache.get(trackId) ?? null);
  const pending = scriptInFlight.get(trackId);
  if (pending) return pending;
  const request = loader(trackId)
    .then((script) => {
      scriptCache.set(trackId, script);
      return script;
    })
    .catch(() => null)
    .finally(() => scriptInFlight.delete(trackId));
  scriptInFlight.set(trackId, request);
  return request;
}

// Runtime worker: loop requestAnimationFrame di-throttle ke effect.fps
// (clamp 1-60, default 60), dt di-clamp 0.1 dtk. Pesan: init (dengan
// OffscreenCanvas), resize, state, pause, resume. Balasan: options
// (pixelated, scale, blur) dan error.
const RUNTIME = `
let effect = null;
let canvas = null;
let info = null;
let state = { positionMs: 0, playing: false, energy: 0 };
let running = false;
let last = 0;
let elapsed = 0;

const fail = (error) => {
  running = false;
  self.postMessage({ type: "error", message: String(error && error.message ? error.message : error) });
};

let pending = 0;

const tick = (now) => {
  if (!running) return;
  pending += last ? (now - last) / 1000 : 0;
  last = now;
  const fps = Math.min(60, Math.max(1, Number(effect.fps) || 60));
  if (pending > 0 && pending < 1 / fps - 0.004) {
    self.requestAnimationFrame(tick);
    return;
  }
  const dt = Math.min(pending, 0.1);
  pending = 0;
  elapsed += dt;
  try {
    effect.frame({ ...state, time: elapsed, dt });
  } catch (error) {
    fail(error);
    return;
  }
  self.requestAnimationFrame(tick);
};

const start = () => {
  if (running || !effect) return;
  running = true;
  last = 0;
  pending = 0;
  self.requestAnimationFrame(tick);
};

self.ambient = (setup) => {
  self.ambientSetup = setup;
};

self.onmessage = (event) => {
  const message = event.data;
  try {
    if (message.type === "init") {
      canvas = message.canvas;
      info = message.info;
      effect = self.ambientSetup(canvas, info) || {};
      effect.frame = effect.frame || (() => {});
      self.postMessage({ type: "options", pixelated: Boolean(effect.pixelated), scale: Number(effect.scale) || 0, blur: typeof effect.blur === "number" ? effect.blur : undefined });
      start();
    } else if (message.type === "resize" && canvas) {
      canvas.width = message.width;
      canvas.height = message.height;
      if (effect && effect.resize) effect.resize(message.width, message.height);
    } else if (message.type === "state") {
      state = { ...state, ...message.state };
    } else if (message.type === "pause") {
      running = false;
    } else if (message.type === "resume") {
      start();
    }
  } catch (error) {
    fail(error);
  }
};
`;

export function buildAmbientWorkerSource(script: string): string {
  return `${RUNTIME}\n;${script}\n;if (typeof self.ambientSetup !== "function") { self.postMessage({ type: "error", message: "ambient() was not called" }); }`;
}

function playbackStateFrom(
  getPlaybackState: () => AmbientPlaybackState,
): AmbientPlaybackState {
  return getPlaybackState();
}

/** Kirim state playback ke worker tiap 250ms; pause saat window
 *  tersembunyi / tidak playing (dengan jeda 700ms supaya fade selesai). */
export function startAmbientFeed(
  worker: Worker,
  getPlaybackState: () => AmbientPlaybackState,
): () => void {
  let running = true;
  let pauseTimer: number | undefined;

  const setRunning = (next: boolean) => {
    if (next) {
      window.clearTimeout(pauseTimer);
      pauseTimer = undefined;
    }
    if (next === running || pauseTimer !== undefined) return;
    if (next) {
      running = true;
      worker.postMessage({ type: "resume" });
      return;
    }
    pauseTimer = window.setTimeout(() => {
      pauseTimer = undefined;
      running = false;
      worker.postMessage({ type: "pause" });
    }, AMBIENT_FADE_MS);
  };
  const sync = () =>
    setRunning(isWindowVisible() && getPlaybackState().playing);

  const sendState = () => {
    sync();
    if (running)
      worker.postMessage({
        type: "state",
        state: playbackStateFrom(getPlaybackState),
      });
  };

  if (!isWindowVisible() || !getPlaybackState().playing) {
    running = false;
    worker.postMessage({ type: "pause" });
  }
  const stateTimer = window.setInterval(sendState, STATE_INTERVAL_MS);
  const stopWatchingVisibility = onWindowVisibilityChange(sync);

  return () => {
    window.clearInterval(stateTimer);
    window.clearTimeout(pauseTimer);
    stopWatchingVisibility();
  };
}

export interface AmbientOptions {
  pixelated: boolean;
  blur: number;
}

interface WorkerMessage {
  type: string;
  message?: string;
  pixelated?: boolean;
  scale?: number;
  blur?: number;
}

function surfaceSize(canvas: HTMLCanvasElement, scale: number) {
  const rect = canvas.getBoundingClientRect();
  return {
    width: Math.max(1, Math.round(rect.width * scale)),
    height: Math.max(1, Math.round(rect.height * scale)),
  };
}

const clampBlur = (blur: number | undefined) =>
  typeof blur === "number" && Number.isFinite(blur)
    ? Math.min(24, Math.max(0, blur))
    : DEFAULT_BLUR_PX;

const clampScale = (scale: number | undefined) =>
  scale && scale > 0 ? Math.min(1, Math.max(0.05, scale)) : DEFAULT_SCALE;

export function useAmbientWorker(
  hostRef: RefObject<HTMLDivElement | null>,
  pixelated: boolean,
  script: string | null,
  onFailure: () => void,
  onOptions: (options: AmbientOptions) => void,
  getPlaybackState: () => AmbientPlaybackState,
) {
  useEffect(() => {
    const host = hostRef.current;
    if (!host || !script) return;
    const canvas = document.createElement("canvas");
    canvas.className = "ambient-canvas";
    host.replaceChildren(canvas);

    if (!canvas.transferControlToOffscreen || typeof Worker === "undefined") {
      canvas.remove();
      onFailure();
      return;
    }
    const source = URL.createObjectURL(
      new Blob([buildAmbientWorkerSource(script)], {
        type: "text/javascript",
      }),
    );
    let worker: Worker;
    try { worker = new Worker(source); } catch {
      canvas.remove();
      URL.revokeObjectURL(source);
      onFailure();
      return;
    }
    let scale = DEFAULT_SCALE;
    const resize = () =>
      worker.postMessage({ type: "resize", ...surfaceSize(canvas, scale) });
    worker.onmessage = (event: MessageEvent<WorkerMessage>) => {
      if (event.data.type === "options") {
        scale = clampScale(event.data.scale);
        onOptions({
          pixelated: Boolean(event.data.pixelated),
          blur: clampBlur(event.data.blur),
        });
        resize();
        return;
      }
      if (event.data.type !== "error") return;
      worker.terminate();
      onFailure();
    };
    worker.onerror = () => {
      worker.terminate();
      onFailure();
    };

    try {
      const size = surfaceSize(canvas, scale);
      const offscreen = canvas.transferControlToOffscreen();
      offscreen.width = size.width;
      offscreen.height = size.height;
      worker.postMessage(
        {
          type: "init",
          canvas: offscreen,
          info: { ...size, state: getPlaybackState() },
        },
        [offscreen],
      );
    } catch {
      worker.terminate();
      URL.revokeObjectURL(source);
      canvas.remove();
      onFailure();
      return;
    }

    const stopFeed = startAmbientFeed(worker, getPlaybackState);
    const resizeObserver = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(resize);
    resizeObserver?.observe(canvas);

    return () => {
      stopFeed();
      resizeObserver?.disconnect();
      worker.terminate();
      URL.revokeObjectURL(source);
      canvas.remove();
    };
    // getPlaybackState membaca ref terbaru, jadi stabil antar render.
  }, [hostRef, script, onFailure, onOptions, getPlaybackState]);

  useEffect(() => {
    const canvas = hostRef.current?.firstElementChild;
    if (canvas instanceof HTMLCanvasElement) {
      canvas.style.imageRendering = pixelated ? "pixelated" : "";
    }
  }, [hostRef, pixelated]);
}

// Mask ambient: meredup ke kanan (tempat lirik) + lubang di sekitar
// elemen [data-ambient-hole] (biasanya cover art fullscreen).
const LYRICS_FADE =
  "linear-gradient(to right, black 30%, rgba(0, 0, 0, 0.12) 62%)";
const HOLE_SELECTOR = "[data-ambient-hole]";
const SETTLE_DELAYS_MS = [120, 450];

function coverHole(host: HTMLElement): string | null {
  const hole = document.querySelector<HTMLElement>(HOLE_SELECTOR);
  if (!hole) return null;
  const hostRect = host.getBoundingClientRect();
  const rect = hole.getBoundingClientRect();
  const x = rect.left - hostRect.left + rect.width / 2;
  const y = rect.top - hostRect.top + rect.height / 2;
  const radius = Math.max(rect.width, rect.height) / 2;
  return `radial-gradient(circle at ${x}px ${y}px, transparent ${radius * 1.1}px, black ${radius * 1.75}px)`;
}

export interface AmbientMask {
  maskImage: string;
  maskComposite: string;
}

export function useAmbientMask(
  hostRef: RefObject<HTMLElement | null>,
): AmbientMask {
  const [hole, setHole] = useState<string | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const update = () => setHole(coverHole(host));
    update();
    const timers = SETTLE_DELAYS_MS.map((delay) =>
      window.setTimeout(update, delay),
    );
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(update);
    observer?.observe(host);
    const target = document.querySelector(HOLE_SELECTOR);
    if (target) observer?.observe(target);
    window.addEventListener("resize", update);
    return () => {
      timers.forEach((timer) => window.clearTimeout(timer));
      observer?.disconnect();
      window.removeEventListener("resize", update);
    };
  }, [hostRef]);

  return hole
    ? { maskImage: `${hole}, ${LYRICS_FADE}`, maskComposite: "intersect" }
    : { maskImage: LYRICS_FADE, maskComposite: "add" };
}

function sceneKey(script: string): string {
  let hash = 0;
  for (let i = 0; i < script.length; i++) {
    hash = (Math.imul(hash, 31) + script.charCodeAt(i)) | 0;
  }
  return `${script.length}:${hash}`;
}

interface AmbientScene {
  key: string;
  script: string;
}

interface AmbientCanvasProps {
  script: string;
  visible: boolean;
  getPlaybackState: () => AmbientPlaybackState;
}

function AmbientCanvas({ script, visible, getPlaybackState }: AmbientCanvasProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  const [options, setOptions] = useState<AmbientOptions>();
  const fail = useCallback(() => setFailed(true), []);
  const mask = useAmbientMask(hostRef);
  useAmbientWorker(
    hostRef,
    options?.pixelated ?? false,
    failed ? null : script,
    fail,
    setOptions,
    getPlaybackState,
  );
  if (failed) return null;
  return (
    <div
      ref={hostRef}
      aria-hidden
      style={{
        ...mask,
        transitionDuration: `${AMBIENT_FADE_MS}ms`,
        filter: options?.blur ? `blur(${options.blur}px)` : undefined,
      }}
      className={cn(
        "ambient-layer",
        visible && options ? "ambient-layer--visible" : "",
      )}
    />
  );
}

export interface AmbientLayerProps {
  trackId: string | undefined;
  /** status playing dari player (bukan dari store internal). */
  playing: boolean;
  positionMs?: number;
  /** loader script per track; tanpa ini + tanpa apiBase -> tidak tampil. */
  loadScript?: AmbientScriptLoader;

}

function useAmbientScript(
  trackId: string | undefined,
  loadScript?: AmbientScriptLoader,
): string | null {
  const [loaded, setLoaded] = useState<{
    trackId: string;
    script: string | null;
  }>();

  useEffect(() => {
    if (!loadScript || !trackId || prefersReducedMotion()) return;
    let active = true;
    void loadAmbientScript(trackId, loadScript).then((script) => {
      if (active) setLoaded({ trackId, script });
    });
    return () => {
      active = false;
    };
  }, [trackId, loadScript]);

  if (!loadScript || !trackId || prefersReducedMotion()) return null;
  const script =
    loaded?.trackId === trackId ? loaded.script : cachedAmbientScript(trackId);
  return script ?? null;
}

/**
 * Lapisan ambient: hanya tampil saat playing, opacity 0.8, crossfade
 * 700ms saat ganti lagu. Error di script -> layer menghilang (fail-safe).
 * Nonaktif total saat reduced motion.
 */
export function AmbientLayer({
  trackId,
  playing,
  positionMs,
  loadScript,
}: AmbientLayerProps) {
  const script = useAmbientScript(trackId, loadScript);
  const enabled = useAmbientEnabled();
  const playbackRef = useRef({ playing, positionMs });
  playbackRef.current = { playing, positionMs };
  const getPlaybackState = useCallback(
    (): AmbientPlaybackState => ({
      playing: playbackRef.current.playing,
      positionMs: playbackRef.current.positionMs ?? usePlaybackStore.getState().currentTimeMs,
    }),
    [],
  );
  const wanted = useMemo<AmbientScene | null>(
    () => (enabled && script ? { key: sceneKey(script), script } : null),
    [enabled, script],
  );
  const [shown, setShown] = useState<AmbientScene | null>(wanted);

  useEffect(() => {
    if (wanted?.key === shown?.key) return;
    const timer = window.setTimeout(
      () => setShown(wanted),
      shown ? AMBIENT_FADE_MS : 0,
    );
    return () => window.clearTimeout(timer);
  }, [wanted, shown]);

  if (!shown) return null;
  return (
    <AmbientCanvas
      key={shown.key}
      script={shown.script}
      visible={playing && wanted?.key === shown.key}
      getPlaybackState={getPlaybackState}
    />
  );
}

// ===========================================================================
// 4. FULLSCREEN AMBIENT — warp + ambient + veil + bingkai kaca
// ===========================================================================

export function FrameGlass() {
  const edge = "frame-glass-edge";
  const cornerClip = "path('M0 0H6A12 12 0 0 0 18 12V18H0Z')";
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 z-20">
      <div className={cn(edge, "inset-x-0 top-0 h-1.5")} />
      <div className={cn(edge, "top-1.5 bottom-[18px] left-0 w-1.5")} />
      <div className={cn(edge, "top-1.5 right-0 bottom-[18px] w-1.5")} />
      <div className={cn(edge, "right-[18px] bottom-0 left-[18px] h-1.5")} />
      <div
        className={cn(edge, "bottom-0 left-0 h-[18px] w-[18px]")}
        style={{ clipPath: cornerClip }}
      />
      <div
        className={cn(edge, "right-0 bottom-0 h-[18px] w-[18px] -scale-x-100")}
        style={{ clipPath: cornerClip }}
      />
    </div>
  );
}

export const WARP_RESIZE_SETTLE_MS = 300;
export const WARP_RENDER_SCALE = 0.5;
const WARP_FADE_IN_MS = 600;

interface WarpBackgroundProps {
  src?: string;
  onLoad?: () => void;
  onError?: (err: Error) => void;
}

/** Warp WebGL dari cover (lihat warp-background.ts). Render scale 0.5. */
export function WarpBackground({ src, onLoad, onError }: WarpBackgroundProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<WarpEngine | null>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let engine: WarpEngine | null = null;
    try {
      engine = new WarpEngine(canvas, {
        warpIntensity: 1.1,
        blurPasses: 8,
        transitionDuration: 1000,
        animationSpeed: 1.0,
        saturation: 1.3,
        scale: 1.18,
        dithering: 0.008,
      }, error => {
        setLoaded(false);
        onError?.(error);
      });
      engineRef.current = engine;
    } catch (err) {
      onError?.(err instanceof Error ? err : new Error(String(err)));
      return;
    }
    const lost = () => { engine?.stop(); setLoaded(false); onError?.(new Error("WebGL context lost")); };
    canvas.addEventListener("webglcontextlost", lost);
    return () => {
      canvas.removeEventListener("webglcontextlost", lost);
      engine?.dispose();
      engineRef.current = null;
    };
  }, [onError]);

  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;
    let settleTimer: ReturnType<typeof setTimeout> | null = null;
    const applySize = () => {
      const rect = container.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const width = Math.max(1, Math.round(rect.width * WARP_RENDER_SCALE));
      const height = Math.max(1, Math.round(rect.height * WARP_RENDER_SCALE));
      if (canvas.width === width && canvas.height === height) return;
      canvas.width = width;
      canvas.height = height;
      try {
        engineRef.current?.resize();
      } catch (error) {
        engineRef.current?.stop();
        setLoaded(false);
        onError?.(error instanceof Error ? error : new Error(String(error)));
      }
    };
    const scheduleSize = () => {
      if (settleTimer) clearTimeout(settleTimer);
      settleTimer = setTimeout(() => {
        settleTimer = null;
        applySize();
      }, WARP_RESIZE_SETTLE_MS);
    };
    const resizeObserver = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(scheduleSize);
    resizeObserver?.observe(container);
    window.addEventListener("resize", scheduleSize, { passive: true });
    applySize();
    return () => {
      if (settleTimer) clearTimeout(settleTimer);
      resizeObserver?.disconnect();
      window.removeEventListener("resize", scheduleSize);
    };
  }, [onError]);

  useEffect(() => {
    const engine = engineRef.current;
    if (!engine || !src) return;
    let isCancelled = false;
    engine
      .loadImage(src)
      .then(() => {
        if (isCancelled) return;
        engine.start();
        setLoaded(true);
        onLoad?.();
      })
      .catch((err) => {
        if (isCancelled) return;
        engine.stop();
        setLoaded(false);
        onError?.(err instanceof Error ? err : new Error(String(err)));
      });
    return () => {
      isCancelled = true;
    };
  }, [src, onLoad, onError]);

  return (
    <div
      ref={containerRef}
      className="absolute inset-0 pointer-events-none overflow-hidden"
    >
      <canvas
        ref={canvasRef}
        className={`absolute inset-0 block h-full w-full transition-opacity duration-500 ${
          loaded ? "opacity-100" : "opacity-0"
        }`}
      />
    </div>
  );
}

export interface FullscreenAmbientProps {
  coverSrc?: string;
  trackId?: string;
  playing: boolean;
  positionMs?: number;
  /** undefined = ikut mode visual (warp/ambient mati di mode "lite"). */
  warp?: boolean;
  ambient?: boolean;
  loadScript?: AmbientScriptLoader;

  /** konten di atas background: kontrol, info lagu, lirik. */
  children?: ReactNode;
}

/**
 * Tumpukan background fullscreen, dari bawah ke atas:
 * base -> fallback cover blur 64px (saat warp belum siap) -> warp WebGL
 * -> AmbientLayer -> veil hitam 40% -> FrameGlass -> children.
 * Selalu data-theme="dark" + bg hitam, apa pun tema aplikasi.
 */
export function FullscreenAmbient({
  coverSrc,
  trackId,
  playing,
  positionMs,
  warp,
  ambient,
  loadScript,
  children,
}: FullscreenAmbientProps) {
  const warpEnabled = useWarpEnabled();
  const ambientEnabled = useAmbientEnabled();
  const reducedMotion = usePrefersReducedMotion();
  const showWarp = Boolean(coverSrc) && !reducedMotion && (warp ?? warpEnabled);
  const showAmbient = Boolean(loadScript) && (ambient ?? ambientEnabled);
  const [warpShown, setWarpShown] = useState(false);
  const [warpWasEnabled, setWarpWasEnabled] = useState(showWarp);
  if (warpWasEnabled !== showWarp) {
    setWarpWasEnabled(showWarp);
    setWarpShown(false);
  }
  const fadeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(fadeTimer.current), [coverSrc, showWarp]);
  const onWarpLoad = useCallback(() => {
    clearTimeout(fadeTimer.current);
    fadeTimer.current = setTimeout(() => setWarpShown(true), WARP_FADE_IN_MS);
  }, []);
  const onWarpError = useCallback((err: Error) => {
    // Warp gagal -> fallback blur tetap tampil, jangan crash.
    clearTimeout(fadeTimer.current);
    setWarpShown(false);
    console.error("warp load error:", err);
  }, []);

  return (
    <div
      data-theme="dark"
      className="dark relative h-full w-full overflow-hidden bg-black text-white"
    >
      <div className="absolute inset-0 overflow-hidden">
        <div
          aria-hidden="true"
          className="absolute inset-0"
          style={{ backgroundColor: "var(--bg-primary)" }}
        />
        {coverSrc && (!warpShown || !showWarp) && (
          <img
            src={coverSrc}
            alt=""
            aria-hidden="true"
            draggable={false}
            className="fullscreen-fallback"
          />
        )}
        {showWarp ? (
          <WarpBackground
            src={coverSrc}
            onLoad={onWarpLoad}
            onError={onWarpError}
          />
        ) : null}
        {showAmbient && loadScript ? (
          <AmbientLayer
            trackId={trackId}
            playing={playing}
            positionMs={positionMs}
            loadScript={loadScript}
          />
        ) : null}
      </div>

      <div className="fullscreen-veil" />
      <FrameGlass />

      <div className="absolute inset-1.5 z-10 flex">{children}</div>
    </div>
  );
}

// ===========================================================================
// 5. DYNAMIC ANIMATION + TRANSPARANSI UI — komponen kecil
// ===========================================================================

export interface LoginBackdropProps {
  /** gambar mark opsional (SVG/PNG) yang menutupi layar. */
  markSrc?: string;
  edgeToEdge?: boolean;
}

/** Backdrop login: dasar #141417 + 3 glow blur 140px + mark opsional. */
export function LoginBackdrop({ markSrc, edgeToEdge = false }: LoginBackdropProps) {
  return (
    <div
      className={cn("login-backdrop", edgeToEdge ? "rounded-none" : "rounded-item")}
    >
      <div className="login-glow login-glow-a" />
      <div className="login-glow login-glow-b" />
      <div className="login-glow login-glow-c" />
      {markSrc ? (
        <img
          src={markSrc}
          alt=""
          aria-hidden="true"
          draggable={false}
          className="absolute inset-0 h-full w-full object-cover"
        />
      ) : null}
    </div>
  );
}
