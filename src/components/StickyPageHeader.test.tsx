import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { act, render, screen, fireEvent } from "@testing-library/react";
import { StickyPageHeader } from "./StickyPageHeader";

class IntersectionObserverMock {
  static instances: IntersectionObserverMock[] = [];
  callback: IntersectionObserverCallback;
  readonly root: Element | Document | null = null;
  readonly rootMargin = "";
  readonly thresholds: ReadonlyArray<number> = [];

  constructor(callback: IntersectionObserverCallback) {
    this.callback = callback;
    IntersectionObserverMock.instances.push(this);
  }
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
  takeRecords(): IntersectionObserverEntry[] {
    return [];
  }
}

describe("StickyPageHeader (Phase 8C focusability fix)", () => {
  const originalIO = window.IntersectionObserver;

  beforeEach(() => {
    IntersectionObserverMock.instances = [];
    vi.stubGlobal("IntersectionObserver", IntersectionObserverMock as unknown as typeof IntersectionObserver);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    void originalIO;
  });

  it("is inert and hidden while the page header is on screen", () => {
    const { container } = render(
      <StickyPageHeader>
        <button type="button">Play</button>
      </StickyPageHeader>,
    );

    const sticky = container.querySelector("div.sticky") as HTMLElement;
    expect(sticky).not.toBeNull();
    expect(sticky.getAttribute("aria-hidden")).toBe("true");
    // Hidden state removes the header from tab order entirely (inert),
    // so its buttons cannot receive focus behind the invisible strip.
    expect(sticky.hasAttribute("inert")).toBe(true);
    expect(screen.queryByRole("button", { name: "Play" })).toBeDefined();
  });

  it("becomes visible and interactive once the header scrolls away", () => {
    const { container } = render(
      <StickyPageHeader>
        <button type="button">Play</button>
      </StickyPageHeader>,
    );

    const observer = IntersectionObserverMock.instances[0];
    act(() => {
      observer.callback(
        [{ isIntersecting: false } as unknown as IntersectionObserverEntry],
        observer as unknown as IntersectionObserver,
      );
    });

    const sticky = container.querySelector("div.sticky") as HTMLElement;
    expect(sticky.getAttribute("aria-hidden")).toBe("false");
    expect(sticky.hasAttribute("inert")).toBe(false);
  });

  it("reveals on manual scroll events without sticking in the hidden state", () => {
    const { container } = render(
      <StickyPageHeader>
        <button type="button">Play</button>
      </StickyPageHeader>,
    );
    const observer = IntersectionObserverMock.instances[0];
    // Initial render shows the strip only after the sentinel leaves the
    // viewport; simulate the scroll-away transition.
    act(() => {
      observer.callback(
        [{ isIntersecting: true } as unknown as IntersectionObserverEntry],
        observer as unknown as IntersectionObserver,
      );
    });
    fireEvent.scroll(window);
    act(() => {
      observer.callback(
        [{ isIntersecting: false } as unknown as IntersectionObserverEntry],
        observer as unknown as IntersectionObserver,
      );
    });
    const sticky = container.querySelector("div.sticky") as HTMLElement;
    expect(sticky.className).toContain("opacity-100");
    expect(sticky.className).not.toContain("pointer-events-none");
  });
});
