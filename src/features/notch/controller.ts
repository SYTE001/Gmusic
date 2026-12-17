import { Channel, invoke } from "@tauri-apps/api/core";
import { create } from "zustand";
import { isWindowsDesktop } from "../../services/platform/desktop";
import { clearMediaNotifications } from "../../stores/dynamicIslandStore";
import { toast } from "../../stores/toastStore";
import type { Action } from "./protocol";

export const useNotchOpen = create<boolean>(() => false);

let current: { close: () => Promise<void> } | undefined;
let queue = Promise.resolve();

function report() {
  toast("error", "Could not update the mini player. Try opening it again.");
}

async function open() {
  const { playbackBridge } = await import("./playback");
  if (!useNotchOpen.getState()) return;
  const session = crypto.randomUUID();
  const channel = new BroadcastChannel(session);
  const playback = playbackBridge(change => channel.postMessage(change));
  let finish!: () => void;
  const destroyed = new Promise<void>(resolve => { finish = resolve; });
  let timer = 0;
  function dispose() {
    if (current !== instance) return;
    current = undefined;
    clearTimeout(timer);
    channel.close();
    playback.dispose();
    finish();
  }
  let closing = false;
  const instance = {
    async close() {
      closing = true;
      try {
        if (await invoke<boolean>("close_notch")) await destroyed;
        else dispose();
      } catch (error) {
        closing = false;
        throw error;
      }
    },
  };
  current = instance;
  const closed = new Channel<null>(() => {
    if (current !== instance) return;
    if (!closing) useNotchOpen.setState(false);
    dispose();
  });
  function fail() {
    if (current !== instance || closing) return;
    report();
    setNotch(false);
  }
  channel.onmessage = ({ data }: MessageEvent<Action>) => {
    if (current !== instance || closing) return;
    if (data.type === "ready") clearTimeout(timer);
    if (data.type === "failed") return fail();
    if (data.type === "close") return setNotch(false);
    playback.handle(data);
  };
  timer = window.setTimeout(fail, 12000);
  try {
    await invoke("open_notch", { session, closed });
  } catch (error) {
    dispose();
    throw error;
  }
}

export function setNotch(wanted: boolean) {
  if (wanted === useNotchOpen.getState() || !isWindowsDesktop()) return queue;
  useNotchOpen.setState(wanted);
  if (wanted) clearMediaNotifications();
  queue = queue.then(async () => {
    if (wanted && !current) await open();
    else if (!wanted && current) await current.close();
  }).catch(() => {
    useNotchOpen.setState(!!current);
    report();
  });
  return queue;
}

export function toggleNotch() {
  return setNotch(!useNotchOpen.getState());
}
