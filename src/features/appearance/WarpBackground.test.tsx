import { act, render, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { WarpBackground } from "./ambient-visual";

const engine = vi.hoisted(() => ({
  loadImage: vi.fn<(src: string) => Promise<void>>(),
  start: vi.fn(), stop: vi.fn(), resize: vi.fn(), dispose: vi.fn(),
}));
vi.mock("./warp-background", () => ({ WarpEngine: class { constructor() { return engine; } } }));

it("keeps one engine across covers, ignores late loads, and disposes on unmount", async () => {
  let finish!: () => void;
  engine.loadImage.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce(undefined);
  const onLoad = vi.fn();
  const view = render(<WarpBackground src="blob:a" onLoad={onLoad} />);
  view.rerender(<WarpBackground src="blob:b" onLoad={onLoad} />);
  await waitFor(() => expect(onLoad).toHaveBeenCalledOnce());
  await act(async () => finish());
  expect(engine.start).toHaveBeenCalledOnce();
  expect(engine.dispose).not.toHaveBeenCalled();
  view.unmount();
  expect(engine.dispose).toHaveBeenCalledOnce();
});
