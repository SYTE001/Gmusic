import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Notch } from "./Notch";
import { emptySnapshot } from "./protocol";

const song = { ...emptySnapshot, id: "one", title: "Long ".repeat(40), duration: 9000, seekable: true, playable: true };
afterEach(() => { vi.useRealTimers(); });

async function tick(ms: number) {
  await act(() => vi.advanceTimersByTimeAsync(ms));
}

it("keeps the complete title tooltip and stable controls across metadata changes", () => {
  const props = { send: vi.fn(), setRegion: vi.fn(async () => {}) };
  const view = render(<Notch state={song} {...props} />);
  const title = screen.getByText("Long ".repeat(40).trim());
  const slider = screen.getByLabelText("Seek");
  for (const text of ["Sun", "W".repeat(4096), "?? ?? ??????? ??".repeat(80)]) {
    const artist = "Artist feat. " + text;
    view.rerender(<Notch state={{ ...song, title: text, artist }} {...props} />);
    expect(title.title).toBe(text);
    expect(title.textContent).toBe(text);
    expect(title.nextElementSibling?.textContent).toBe(artist);
    expect(screen.getByLabelText("Seek")).toBe(slider);
  }
  expect(props.setRegion).not.toHaveBeenCalled();
});

it("debounces the whole surface, handles reentry and blocks hover after Escape", async () => {
  vi.useFakeTimers();
  const setRegion = vi.fn(async () => {});
  const view = render(<Notch state={song} send={vi.fn()} setRegion={setRegion} />);
  const surface = screen.getByRole("main");
  fireEvent.pointerEnter(surface);
  await tick(119);
  fireEvent.pointerLeave(surface);
  await tick(400);
  expect(setRegion).not.toHaveBeenCalled();
  fireEvent.pointerEnter(surface);
  await tick(120);
  expect(setRegion.mock.calls).toEqual([["expanded"]]);
  await tick(220);
  fireEvent.pointerLeave(surface);
  await tick(349);
  fireEvent.pointerEnter(surface);
  await tick(350);
  expect(surface.className).toBe("expanded");
  fireEvent.keyDown(document, { key: "Escape" });
  await tick(200);
  fireEvent.pointerEnter(surface);
  await tick(400);
  expect(surface.className).toBe("compact");
  fireEvent.pointerLeave(surface);
  fireEvent.pointerEnter(surface);
  await tick(350);
  expect(surface.className).toBe("expanded");
  fireEvent.pointerLeave(surface);
  await tick(350);
  expect(surface.className).toBe("compact");
  await tick(180);
  expect(setRegion.mock.calls).toEqual([["expanded"], ["compact"], ["expanded"], ["compact"]]);
  fireEvent.pointerEnter(surface);
  view.unmount();
  await tick(500);
  expect(setRegion).toHaveBeenCalledTimes(4);
});

it("keeps a scrub alive outside until release and commits once", async () => {
  vi.useFakeTimers();
  const send = vi.fn();
  render(<Notch state={song} send={send} setRegion={vi.fn(async () => {})} />);
  const surface = screen.getByRole("main");
  fireEvent.pointerEnter(surface);
  await tick(350);
  const slider = screen.getByRole("slider");
  fireEvent.pointerDown(slider, { pointerId: 3 });
  fireEvent.input(slider, { target: { value: "4200" } });
  fireEvent.pointerLeave(surface);
  await tick(500);
  expect(surface.className).toBe("expanded");
  fireEvent.pointerUp(slider, { pointerId: 3, clientX: 500 });
  // WebView2 dispatches change after pointerup restores the controlled value.
  fireEvent.change(slider, { target: { value: "120" } });
  expect(send.mock.calls.flat().filter(a => a.type === "seek")).toEqual([
    { type: "seek", id: "one", generation: 0, position: 4200 },
  ]);
  await tick(450);
  expect(surface.className).toBe("compact");
});

it("keeps transport separate, restores focus and cancels stale scrubs", async () => {
  vi.useFakeTimers();
  const send = vi.fn();
  const setRegion = vi.fn(async () => {});
  const view = (id: string) => <Notch state={{ ...song, id }} send={send} setRegion={setRegion} />;
  const root = render(view("one"));
  expect(send.mock.calls).toEqual([[{ type: "progress", enabled: false }]]);
  send.mockClear();
  fireEvent.click(screen.getByRole("button", { name: "Play" }));
  expect(send.mock.calls).toEqual([[{ type: "toggle" }]]);
  expect(setRegion).not.toHaveBeenCalled();
  expect(screen.queryByLabelText(/expand|collapse|close/i)).toBeNull();
  const play = screen.getByRole("button", { name: "Play" });
  play.focus();
  fireEvent.keyDown(play, { key: "ArrowDown" });
  await act(() => vi.advanceTimersByTimeAsync(300));
  const range = screen.getByRole("slider");
  fireEvent.pointerDown(range, { pointerId: 1 });
  fireEvent.input(range, { target: { value: "4000" } });
  root.rerender(view("two"));
  fireEvent.pointerUp(screen.getByRole("slider"), { pointerId: 1 });
  expect(send.mock.calls.flat().filter(a => a.type === "seek")).toHaveLength(0);
  screen.getByLabelText("Next track").focus();
  fireEvent.keyDown(document, { key: "Escape" });
  await act(() => vi.advanceTimersByTimeAsync(250));
  expect(setRegion.mock.calls).toEqual([["expanded"], ["compact"]]);
  expect(document.activeElement).toBe(play);
});

it("returns to compact even when Escape interrupts native expansion", async () => {
  vi.useFakeTimers();
  let resolve!: () => void;
  const pending = new Promise<void>(done => { resolve = done; });
  const setRegion = vi.fn(async (mode: string) => { if (mode === "expanded") await pending; });
  render(<Notch state={emptySnapshot} send={vi.fn()} setRegion={setRegion} />);
  expect(screen.getByRole("button", { name: "Play" }).hasAttribute("disabled")).toBe(true);
  fireEvent.pointerEnter(screen.getByRole("main"));
  await tick(120);
  fireEvent.keyDown(document, { key: "Escape" });
  expect(setRegion.mock.calls).toEqual([["expanded"]]);
  resolve();
  await tick(500);
  expect(screen.queryByRole("slider")).toBeNull();
  expect(setRegion.mock.calls.at(-1)).toEqual(["compact"]);
});

it("holds a pressed control outside and reverses without remounting", async () => {
  vi.useFakeTimers();
  const setRegion = vi.fn(async () => {});
  const view = render(<Notch state={song} send={vi.fn()} setRegion={setRegion} />);
  const surface = screen.getByRole("main");
  const play = screen.getByLabelText("Play");
  const slider = screen.getByLabelText("Seek");
  fireEvent.pointerEnter(surface);
  await tick(120);
  fireEvent.pointerDown(play);
  fireEvent.pointerLeave(surface);
  await tick(600);
  expect(surface.className).toBe("expanded");
  fireEvent.pointerUp(document);
  await tick(349);
  expect(surface.className).toBe("expanded");
  await tick(1);
  expect(surface.className).toBe("compact");
  fireEvent.pointerEnter(surface);
  await tick(120);
  expect(surface.className).toBe("expanded");
  expect(screen.getByLabelText("Play")).toBe(play);
  expect(screen.getByRole("slider")).toBe(slider);
  fireEvent.pointerLeave(surface);
  view.unmount();
  await tick(400);
  expect(setRegion.mock.calls).toEqual([["expanded"], ["compact"], ["expanded"]]);
});

it("ignores the old clip completion after reversing a collapse", async () => {
  vi.useFakeTimers();
  let finish!: () => void;
  class Clip {
    transitionProperty = "clip-path";
    finished = new Promise<void>(done => { finish = done; });
  }
  vi.stubGlobal("CSSTransition", Clip);
  try {
    const setRegion = vi.fn(async () => {});
    render(<Notch state={song} send={vi.fn()} setRegion={setRegion} />);
    const surface = screen.getByRole("main");
    const clip = new Clip();
    Object.defineProperty(surface, "getAnimations", { value: () => [clip] });
    fireEvent.pointerEnter(surface);
    await tick(120);
    fireEvent.pointerLeave(surface);
    await tick(350);
    expect(surface.className).toBe("compact");
    fireEvent.pointerEnter(surface);
    await tick(120);
    finish();
    await tick(100);
    expect(surface.className).toBe("expanded");
    expect(setRegion.mock.calls).toEqual([["expanded"]]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("idles without playback updates resetting the timer, then requires uninterrupted dwell", async () => {
  vi.useFakeTimers();
  let hover!: (inside: boolean) => void;
  const setRegion = vi.fn(async (_mode: string, watch?: typeof hover) => { if (watch) hover = watch; });
  const props = { setRegion, send: vi.fn() };
  const view = render(<Notch state={song} {...props} />);
  const surface = screen.getByRole("main");
  await tick(2999);
  view.rerender(<Notch state={{ ...song, title: "Next", playing: true }} {...props} />);
  expect(surface.className).toBe("compact");
  await tick(1);
  expect(surface.className).toBe("super-compact");
  expect(screen.queryByRole("button")).toBeNull();
  fireEvent.pointerEnter(surface);
  await tick(500);
  expect(surface.className).toBe("super-compact");
  hover(true);
  await tick(249);
  act(() => hover(false));
  await tick(500);
  expect(setRegion.mock.calls.map(([mode]) => mode)).toEqual(["preview", "super-compact"]);
  hover(true);
  await tick(250);
  expect(surface.className).toBe("expanded");
  fireEvent.pointerLeave(surface);
  await tick(349);
  expect(surface.className).toBe("expanded");
  await tick(1);
  expect(surface.className).toBe("compact");
  await tick(3000);
  expect(surface.className).toBe("super-compact");
  hover(true);
  view.unmount();
  await tick(400);
  expect(setRegion.mock.calls.map(([mode]) => mode)).toEqual([
    "preview", "super-compact", "preview", "expanded", "compact", "preview", "super-compact",
  ]);
});

it("restores click-through if the pointer leaves during native wake", async () => {
  vi.useFakeTimers();
  let hover!: (inside: boolean) => void;
  let finish!: () => void;
  const wake = new Promise<void>(resolve => { finish = resolve; });
  const setRegion = vi.fn(async (mode: string, watch?: typeof hover) => {
    if (watch) hover = watch;
    if (mode === "expanded") await wake;
  });
  render(<Notch state={song} send={vi.fn()} setRegion={setRegion} />);
  const surface = screen.getByRole("main");
  await tick(3000);
  hover(true);
  await tick(250);
  expect(setRegion.mock.calls.at(-1)).toEqual(["expanded"]);
  act(() => hover(false));
  finish();
  await tick(500);
  expect(surface.className).toBe("super-compact");
  expect(setRegion.mock.calls.at(-1)?.[0]).toBe("super-compact");
  hover(true);
  await tick(250);
  expect(surface.className).toBe("expanded");
});

it("reverses the intermediate compact reveal when the activation strip is left", async () => {
  vi.useFakeTimers();
  let hover!: (inside: boolean) => void;
  const setRegion = vi.fn(async (_mode: string, watch?: typeof hover) => { if (watch) hover = watch; });
  render(<Notch state={song} send={vi.fn()} setRegion={setRegion} />);
  const surface = screen.getByRole("main");
  await tick(3000);
  let finish!: () => void;
  class Clip {
    transitionProperty = "clip-path";
    finished = new Promise<void>(resolve => { finish = resolve; });
  }
  vi.stubGlobal("CSSTransition", Clip);
  try {
    const clip = new Clip();
    Object.defineProperty(surface, "getAnimations", { value: () => [clip] });
    hover(true);
    await tick(250);
    expect(surface.className).toBe("compact");
    act(() => hover(false));
    finish();
    await tick(300);
    expect(surface.className).toBe("super-compact");
    expect(setRegion.mock.calls.map(([mode]) => mode)).toEqual([
      "preview", "super-compact", "preview", "super-compact",
    ]);
  } finally {
    vi.unstubAllGlobals();
  }
});
