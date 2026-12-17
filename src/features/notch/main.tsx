import { createRoot } from "react-dom/client";
import { Channel, invoke } from "@tauri-apps/api/core";
import { isWindowsDesktop } from "../../services/platform/desktop";
import { Notch, type SetRegion } from "./Notch";
import { emptySnapshot, type Send, type Snapshot } from "./protocol";

const session = (window as Window & { __GMUSIC_NOTCH__?: string }).__GMUSIC_NOTCH__;
if (isWindowsDesktop() && session) {
  const channel = new BroadcastChannel(session);
  const send: Send = action => channel.postMessage(action);
  const setRegion: SetRegion = (mode, onHover) => invoke<boolean>("notch_bounds", {
    mode, hover: onHover ? new Channel<boolean>(onHover) : null,
  });
  const root = createRoot(document.getElementById("root")!);
  let state = emptySnapshot;
  let active = true;
  const timeout = window.setTimeout(() => {
    void invoke("notch_dismiss");
  }, 8000);
  channel.onmessage = ({ data }: MessageEvent<Partial<Snapshot>>) => {
    clearTimeout(timeout);
    state = { ...state, ...data };
    root.render(<Notch state={state} send={send} setRegion={setRegion} />);
  };
  window.addEventListener("pagehide", () => {
    active = false;
    clearTimeout(timeout);
    root.unmount();
    channel.close();
  }, { once: true });
  send({ type: "ready" });
  // Show only after the initial snapshot has committed.
  const observer = new MutationObserver(() => {
    observer.disconnect();
    if (active) void setRegion("compact").catch(() => send({ type: "failed" }));
  });
  observer.observe(document.getElementById("root")!, { childList: true });
  window.addEventListener("pagehide", () => observer.disconnect(), { once: true });
}
