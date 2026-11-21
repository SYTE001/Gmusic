import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { SegmentedControl } from "./SegmentedControl";

const OPTIONS = [
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
  { value: "system", label: "System" },
] as const;

describe("SegmentedControl", () => {
  it("marks the active option as selected", () => {
    render(<SegmentedControl value="dark" onChange={() => undefined} options={OPTIONS} label="Theme" />);
    const active = screen.getByRole("radio", { checked: true });
    expect(active).toHaveProperty("textContent", "Dark");
  });

  it("reports the chosen value when a segment is clicked", () => {
    const onChange = vi.fn();
    render(<SegmentedControl value="light" onChange={onChange} options={OPTIONS} label="Theme" />);
    fireEvent.click(screen.getByRole("radio", { name: "System" }));
    expect(onChange).toHaveBeenCalledWith("system");
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("groups the segments under one accessible label", () => {
    render(<SegmentedControl value="light" onChange={() => undefined} options={OPTIONS} label="Theme" />);
    const group = screen.getByRole("radiogroup", { name: "Theme" });
    expect(group.querySelectorAll("button").length).toBe(3);
  });

  it("moves selection and focus with arrow keys and wraps around (Phase 8C)", () => {
    const onChange = vi.fn();
    const { rerender } = render(<SegmentedControl value="light" onChange={onChange} options={OPTIONS} label="Theme" />);
    const light = screen.getByRole("radio", { name: "Light" });
    light.focus();

    fireEvent.keyDown(light, { key: "ArrowRight" });
    expect(onChange).toHaveBeenLastCalledWith("dark");
    expect(document.activeElement).toBe(screen.getByRole("radio", { name: "Dark" }));

    // The parent owns the value; re-render with the new selection before the
    // next arrow press, as the real settings screen would.
    rerender(<SegmentedControl value="dark" onChange={onChange} options={OPTIONS} label="Theme" />);
    fireEvent.keyDown(screen.getByRole("radio", { name: "Dark" }), { key: "ArrowRight" });
    expect(onChange).toHaveBeenLastCalledWith("system");

    // Wrap-around: from the last option ArrowRight returns to the first
    rerender(<SegmentedControl value="system" onChange={onChange} options={OPTIONS} label="Theme" />);
    fireEvent.keyDown(screen.getByRole("radio", { name: "System" }), { key: "ArrowRight" });
    expect(onChange).toHaveBeenLastCalledWith("light");
  });

  it("uses a roving tabindex: only the selected segment is tabbable (Phase 8C)", () => {
    render(<SegmentedControl value="dark" onChange={() => undefined} options={OPTIONS} label="Theme" />);
    expect(screen.getByRole("radio", { name: "Dark" }).getAttribute("tabindex")).toBe("0");
    expect(screen.getByRole("radio", { name: "Light" }).getAttribute("tabindex")).toBe("-1");
    expect(screen.getByRole("radio", { name: "System" }).getAttribute("tabindex")).toBe("-1");
  });
});
