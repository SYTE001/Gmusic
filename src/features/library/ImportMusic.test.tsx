import { describe, expect, it, vi } from "vitest";
import { act, render, screen, fireEvent, waitFor } from "@testing-library/react";
import { ImportDrop, ImportOutcomeDialog } from "./ImportMusic";
import { useLibraryStore } from "../../stores/libraryStore";
import type { ImportOutcome } from "../../types";

it("shows the web drop indicator only during file dragging and forwards files to import", async () => {
  const { importItems: original, status } = useLibraryStore.getState();
  const importItems = vi.fn<typeof original>().mockReturnValue(new Promise(() => undefined));
  useLibraryStore.setState({ importItems, status: "ready" });
  try {
    render(<ImportDrop />);
    const file = new File(["audio"], "test.wav", { type: "audio/wav" });
    const dataTransfer = { types: ["Files"], files: [file] };
    expect(screen.queryByRole("status")).toBeNull();
    fireEvent.dragEnter(window, { dataTransfer });
    expect(screen.getByRole("status").textContent).toBe("Drop audio files or folders to import");
    await act(async () => { fireEvent.drop(window, { dataTransfer }); });
    expect(screen.queryByRole("status")).toBeNull();
    await waitFor(() => expect(importItems).toHaveBeenCalledWith([file]));
  } finally {
    useLibraryStore.setState({ importItems: original, status });
  }
});

it("traverses a dropped folder and retains valid entries when a sibling cannot be read", async () => {
  const original = useLibraryStore.getState();
  const importItems = vi.fn<typeof original.importItems>().mockReturnValue(new Promise(() => undefined));
  useLibraryStore.setState({ importItems, status: "ready" });
  const fileHandle = { kind: "file", name: "track.wav" };
  const folder = {
    kind: "directory",
    async *entries() { yield ["track.wav", fileHandle]; },
  };
  try {
    render(<ImportDrop />);
    await act(async () => {
      fireEvent.drop(window, { dataTransfer: {
        types: ["Files"], files: [], items: [
          { kind: "file", getAsFileSystemHandle: () => Promise.resolve(folder) },
          { kind: "file", getAsFileSystemHandle: () => Promise.reject(new Error("denied")) },
        ],
      } });
    });
    expect(importItems).toHaveBeenCalledOnce();
    expect(importItems).toHaveBeenCalledWith([fileHandle]);
  } finally {
    useLibraryStore.setState({ importItems: original.importItems, status: original.status });
  }
});

describe("ImportOutcomeDialog UI component", () => {
  it("renders null when nothing skipped, failed, updated, or needs review", () => {
    const outcome: ImportOutcome = {
      added: 5,
      updated: 0,
      duplicatesSkipped: 0,
      unsupported: [],
      failed: [],
      sessionOnlyAdded: 0,
    };
    const { container } = render(<ImportOutcomeDialog outcome={outcome} onClose={vi.fn()} />);
    expect(container.firstChild).toBeNull();
  });

  it("renders report with added, updated, skipped, and needs review items", () => {
    const onClose = vi.fn();
    const outcome: ImportOutcome = {
      added: 2,
      updated: 3,
      duplicatesSkipped: 1,
      needsReview: [
        { fileName: "song_alt.mp3", reason: "Possible alternate recording" },
      ],
      unsupported: ["bad.xyz"],
      failed: [{ fileName: "locked.mp3", reason: "Access denied" }],
      sessionOnlyAdded: 0,
    };

    render(<ImportOutcomeDialog outcome={outcome} onClose={onClose} />);

    const dialog = screen.getByRole("dialog", { name: "Import report" });
    expect(dialog).toBeTruthy();
    expect(dialog.textContent).toContain("Added 2 tracks");
    expect(dialog.textContent).toContain("Updated 3 existing tracks");
    expect(dialog.textContent).toContain("Skipped 1 duplicate");
    expect(dialog.textContent).toContain("Tracks to review");
    expect(dialog.textContent).toContain("song_alt.mp3 — Possible alternate recording");
    expect(dialog.textContent).toContain("Unsupported or undecodable files");
    expect(dialog.textContent).toContain("bad.xyz");
    expect(dialog.textContent).toContain("locked.mp3 — Access denied");

    fireEvent.click(screen.getByRole("button", { name: "Got it" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
