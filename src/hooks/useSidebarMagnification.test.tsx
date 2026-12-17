import { fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useSidebarMagnification } from "./useSidebarMagnification";

function Sidebar() {
  const ref = useSidebarMagnification();
  return <aside ref={ref}>
    <a aria-current="page"><svg />Home</a>
    <button><svg />Search</button>
    <a><img alt="" />Playlist</a>
  </aside>;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("springs from fixed slot centers, then releases the visuals and stops", () => {
  vi.useFakeTimers();
  vi.stubGlobal("PointerEvent", class extends MouseEvent {
    pointerType: string;
    constructor(type: string, init: PointerEventInit) {
      super(type, init);
      this.pointerType = init.pointerType ?? "mouse";
    }
  });
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("fine") }));
  const { container, unmount } = render(<Sidebar />);
  const sidebar = container.querySelector("aside")!;
  const icons = Array.from(sidebar.children, (slot, index) => {
    slot.getBoundingClientRect = () => new DOMRect(0, 80 + index * 45, 100, 40);
    return slot.firstElementChild as SVGSVGElement | HTMLImageElement;
  });
  const scales = () => icons.map(icon => Number(icon.style.scale || 1));
  fireEvent.pointerMove(sidebar, { pointerType: "mouse", clientY: 100 });
  vi.advanceTimersByTime(64);
  expect(scales()[0]).toBeGreaterThan(scales()[1]);
  expect(scales()[0]).toBeLessThan(1.25);
  vi.advanceTimersByTime(800);
  expect(scales()).toEqual([1.25, 1.125, 1]);
  expect(vi.getTimerCount()).toBe(0);
  fireEvent.pointerMove(sidebar, { pointerType: "mouse", clientY: 190 });
  vi.advanceTimersByTime(800);
  expect(scales()).toEqual([1, 1.125, 1.25]);
  fireEvent.pointerLeave(sidebar);
  vi.advanceTimersByTime(64);
  expect(scales()[2]).toBeGreaterThan(1);
  expect(scales()[2]).toBeLessThan(1.25);
  vi.advanceTimersByTime(800);
  expect(icons.every(icon => !icon.style.scale)).toBe(true);
  fireEvent.pointerMove(sidebar, { pointerType: "touch", clientY: 100 });
  expect(vi.getTimerCount()).toBe(0);
  fireEvent.pointerMove(sidebar, { pointerType: "mouse", clientY: 100 });
  vi.advanceTimersByTime(32);
  unmount();
  expect(vi.getTimerCount()).toBe(0);
});
