import { act, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { DesktopAppearanceRoot } from "./DesktopAppearanceRoot";

vi.mock("../../stores/desktopAppearanceStore", () => ({
  useDesktopAppearanceStore: Object.assign(
    (select: (state: { supported: boolean }) => boolean) => select({ supported: true }),
    { getState: () => ({ init: async () => undefined }) },
  ),
  useSoftAmbient: () => true,
}));

vi.mock("./AmbientBackdrop", () => ({
  default: () => <div aria-label="Ambient backdrop" />,
}));

afterEach(() => vi.useRealTimers());

it("renders the shell before loading the optional backdrop", async () => {
  vi.useFakeTimers();
  render(<DesktopAppearanceRoot><main>Library</main></DesktopAppearanceRoot>);

  expect(screen.getByRole("main").textContent).toBe("Library");
  expect(screen.queryByRole("group", { name: "Window controls" })).toBeNull();
  await act(() => vi.advanceTimersToNextFrame());
  expect(screen.queryByLabelText("Ambient backdrop")).toBeNull();

  await act(async () => {
    vi.advanceTimersToNextFrame();
    await vi.dynamicImportSettled();
  });
  expect(screen.queryByLabelText("Ambient backdrop")).not.toBeNull();
});
