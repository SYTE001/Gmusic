import { flushSync } from "react-dom";
import { useEffect, useRef, useState } from "react";
import { MusicNoteIcon, NextIcon, PauseIcon, PlayIcon, PrevIcon } from "../../components/Icons";
import { formatClock } from "../../utils/misc";
import type { Send, Snapshot } from "./protocol";
import "./notch.css";

export type IslandMode = "compact" | "expanded" | "super-compact";
// Preview uses compact bounds with native click-through during strip transitions.
type Region = IslandMode | "preview";
export type SetRegion = (mode: Region, onHover?: (inside: boolean) => void) => Promise<boolean | void>;

type Props = {
  state: Snapshot;
  send: Send;
  setRegion: SetRegion;
};

function Timeline({ state, send }: Pick<Props, "state" | "send">) {
  const [preview, setPreview] = useState<number>();
  const dragging = useRef(false);
  const value = Math.min(preview ?? state.position, state.duration);
  function commit(position: number) {
    if (state.seekable) send({ type: "seek", id: state.id, generation: state.generation, position });
  }
  function cancel() {
    dragging.current = false;
    setPreview(undefined);
  }
  return <div className="timeline">
    <span>{formatClock(value)}</span>
    <input type="range" min={0} max={state.duration} step={1} value={value}
      aria-label="Seek" aria-valuetext={formatClock(value)} disabled={!state.seekable}
      style={{ backgroundSize: (state.duration ? 100 * value / state.duration : 0) + "% 3px, 100% 3px" }}
      onPointerDown={event => {
        dragging.current = true;
        event.currentTarget.setPointerCapture?.(event.pointerId);
      }}
      // WebView2 fires change again after pointerup, with the old controlled value.
      onInput={event => {
        const position = event.currentTarget.valueAsNumber;
        if (dragging.current) setPreview(position);
        else commit(position);
      }}
      onKeyDown={event => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        commit(value + (event.key === "ArrowLeft" ? -5000 : 5000));
      }}
      onPointerUp={event => {
        if (dragging.current) commit(event.currentTarget.valueAsNumber);
        cancel();
      }}
      onLostPointerCapture={cancel} onPointerCancel={cancel} onBlur={cancel} />
    <span>{formatClock(state.duration || null)}</span>
  </div>;
}

export function Notch({ state, send, setRegion }: Props) {
  const [visible, setVisible] = useState<IslandMode>("compact");
  const expanded = visible === "expanded";
  const root = useRef<HTMLElement>(null);
  const play = useRef<HTMLButtonElement>(null);
  const pending = useRef(Promise.resolve());

  useEffect(() => {
    const surface = root.current!;
    let inside = false;
    let blocked = false;
    let pressed: number | null = null;
    let timer = 0;
    let revision = 0;
    let target: IslandMode = "compact";
    let native: Region = "compact";
    let disposed = false;

    function schedule(action: () => void, delay: number) {
      clearTimeout(timer);
      timer = window.setTimeout(action, delay);
    }

    // Read the actual transition so reversal and reduced motion need no fallback timer.
    function reveal(mode: IslandMode, current: number, done?: () => void) {
      flushSync(() => setVisible(mode));
      if (!done) return;
      const motion = surface.getAnimations?.().find(a =>
        a instanceof CSSTransition && a.transitionProperty === "clip-path");
      const finish = () => { if (revision === current) done(); };
      if (motion) void motion.finished.then(finish, finish);
      else finish();
    }

    function shrink(current: number) {
      reveal("super-compact", current, () => region("super-compact", current));
    }

    function stripHover(over: boolean) {
      if (disposed || target !== "super-compact") return;
      const current = ++revision;
      clearTimeout(timer);
      if (!over) {
        shrink(current);
        return;
      }
      schedule(() => region("preview", current, () =>
        reveal("compact", current, () => region("expanded", current))), 250);
    }

    function region(mode: Region, current: number, done?: () => void) {
      pending.current = pending.current.then(async () => {
        if (revision !== current) return;
        if (native !== mode) {
          const watching = native === "super-compact" || native === "preview";
          const applied = !watching && (mode === "preview" || mode === "super-compact")
            ? await setRegion(mode, stripHover)
            : await setRegion(mode);
          // The native side rechecks the strip immediately before accepting input.
          if (applied === false) {
            if (revision === current) stripHover(false);
            return;
          }
          native = mode;
          if (disposed) return;
          if (watching && mode === "expanded") {
            if (revision !== current) {
              // A leave crossed the successful wake acknowledgement. Re-arm input.
              clearTimeout(timer);
              region("super-compact", ++revision);
              return;
            }
            target = "expanded";
            inside = true;
          }
        }
        if (revision !== current) return;
        if (mode === "expanded") reveal(mode, current);
        done?.();
      }).catch(() => { if (!disposed) send({ type: "failed" }); });
    }

    function idle() {
      schedule(() => {
        target = "super-compact";
        inside = false;
        blocked = false;
        const current = ++revision;
        region("preview", current, () => shrink(current));
      }, 3000);
    }

    function expand() {
      target = "expanded";
      region(target, ++revision);
    }

    function collapse() {
      target = "compact";
      clearTimeout(timer);
      const current = ++revision;
      if (surface.contains(document.activeElement)) play.current?.focus();
      reveal("compact", current, () => {
        region("compact", current);
        if (!inside && pressed === null) idle();
      });
    }

    function hover(over: boolean) {
      if (target === "super-compact") return;
      inside = over;
      clearTimeout(timer);
      if (!over) blocked = false;
      if (blocked || pressed !== null) return;
      if (over) {
        if (target === "compact") schedule(expand, 120);
      } else if (target === "expanded") {
        schedule(collapse, 350);
      } else idle();
    }
    idle();
    const enter = (event: PointerEvent) => { if (event.pointerType !== "touch") hover(true); };
    const leave = (event: PointerEvent) => { if (event.pointerType !== "touch") hover(false); };
    const press = (event: PointerEvent) => {
      if (target === "super-compact" || !(event.target as Element).closest("button,input")) return;
      const button = (event.target as Element).closest("button");
      button?.setPointerCapture?.(event.pointerId);
      pressed = event.pointerId;
      clearTimeout(timer);
    };
    const release = (event: PointerEvent) => {
      if (pressed !== event.pointerId) return;
      pressed = null;
      const hit = document.elementFromPoint?.(event.clientX, event.clientY);
      hover(hit === undefined ? inside : surface.contains(hit));
    };
    const blur = () => {
      if (pressed !== null) {
        pressed = null;
        hover(inside);
      }
    };
    const key = (event: KeyboardEvent) => {
      if (target === "super-compact") return;
      if (event.key === "Escape") {
        blocked = inside;
        collapse();
      } else if (event.key === "ArrowDown" && event.target === play.current) {
        event.preventDefault();
        clearTimeout(timer);
        expand();
      }
    };
    surface.addEventListener("pointerenter", enter);
    surface.addEventListener("pointerleave", leave);
    surface.addEventListener("pointerdown", press);
    document.addEventListener("pointerup", release);
    document.addEventListener("pointercancel", release);
    document.addEventListener("lostpointercapture", release);
    document.addEventListener("keydown", key);
    window.addEventListener("blur", blur);
    return () => {
      disposed = true;
      revision++;
      clearTimeout(timer);
      surface.removeEventListener("pointerenter", enter);
      surface.removeEventListener("pointerleave", leave);
      surface.removeEventListener("pointerdown", press);
      document.removeEventListener("pointerup", release);
      document.removeEventListener("pointercancel", release);
      document.removeEventListener("lostpointercapture", release);
      document.removeEventListener("keydown", key);
      window.removeEventListener("blur", blur);
    };
  }, [setRegion, send]);

  useEffect(() => {
    const sync = () => send({ type: "progress", enabled: expanded && !document.hidden });
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => document.removeEventListener("visibilitychange", sync);
  }, [expanded, send]);

  return <main ref={root} className={visible} data-playing={state.playing} inert={visible === "super-compact"}>
    <span className="cover" title={state.title}>
      <MusicNoteIcon size={16} />
      {state.art && <img alt="" src={state.art} />}
    </span>
    <span aria-hidden className="meter"><i /><i /><i /><i /><i /></span>
    <div className="panel" inert={!expanded} aria-hidden={!expanded}>
      <div className="copy"><strong title={state.title}>{state.title}</strong><span>{state.artist}</span></div>
      <Timeline key={JSON.stringify([state.id, state.generation])} state={state} send={send} />
    </div>
    <footer>
      <button inert={!expanded} aria-hidden={!expanded} disabled={!state.queued} aria-label="Previous track" onClick={() => send({ type: "previous" })}><PrevIcon size={19} /></button>
      <button ref={play} className="play" inert={visible === "super-compact"} aria-hidden={visible === "super-compact"} aria-label={state.playing ? "Pause" : "Play"} disabled={!state.playable}
        aria-keyshortcuts="ArrowDown" onClick={() => send({ type: "toggle" })}>
        {state.playing ? <PauseIcon size={18} /> : <PlayIcon size={18} />}
      </button>
      <button inert={!expanded} aria-hidden={!expanded} disabled={!state.queued} aria-label="Next track" onClick={() => send({ type: "next" })}><NextIcon size={19} /></button>
    </footer>
  </main>;
}
