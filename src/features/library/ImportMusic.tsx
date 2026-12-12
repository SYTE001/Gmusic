import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useLibraryStore } from "../../stores/libraryStore";
import { toast } from "../../stores/toastStore";
import {
  audioAcceptAttribute,
  pickAudioFilesWithPicker,
  pickAudioFolderWithPicker,
  type ImportItem,
} from "../../services/library/importService";
import { fileSystemAccessSupported, isMobileWeb } from "../../services/file-access/FileAccessService";
import { inspectDesktopAudioPaths, isTauriRuntime, pickDesktopAudioFiles, pickDesktopAudioFolder } from "../../services/platform/desktop";
import { Modal } from "../../components/Modal";
import { FolderIcon, ImportIcon } from "../../components/Icons";
import type { ImportOutcome } from "../../types";

/** Human-readable summary of an import run, including everything skipped. */
export function ImportOutcomeDialog({ outcome, onClose }: { outcome: ImportOutcome; onClose: () => void }) {
  const updatedCount = outcome.updated ?? 0;
  const needsReviewCount = outcome.needsReview?.length ?? 0;
  if (
    outcome.duplicatesSkipped === 0 &&
    outcome.unsupported.length === 0 &&
    outcome.failed.length === 0 &&
    updatedCount === 0 &&
    needsReviewCount === 0
  ) {
    return null;
  }
  return (
    <Modal open title="Import report" onClose={onClose} width="max-w-md">
      <div className="space-y-3 text-sm">
        <p className="text-text-secondary">
          Added <strong className="text-text-primary">{outcome.added}</strong> track
          {outcome.added === 1 ? "" : "s"}.
          {updatedCount > 0 && (
            <>
              {" "}
              Updated <strong className="text-text-primary">{updatedCount}</strong> existing track
              {updatedCount === 1 ? "" : "s"}.
            </>
          )}
          {outcome.duplicatesSkipped > 0 && (
            <>
              {" "}
              Skipped <strong className="text-text-primary">{outcome.duplicatesSkipped}</strong> duplicate
              {outcome.duplicatesSkipped === 1 ? "" : "s"}.
            </>
          )}
        </p>
        {outcome.needsReview && outcome.needsReview.length > 0 && (
          <div>
            <h3 className="mb-1 font-medium text-text-primary">Tracks to review</h3>
            <ul className="max-h-32 space-y-1 overflow-y-auto text-xs text-text-muted">
              {outcome.needsReview.map((item, idx) => (
                <li key={idx} className="truncate">
                  {item.fileName} — {item.reason}
                </li>
              ))}
            </ul>
          </div>
        )}
        {outcome.unsupported.length > 0 && (
          <div>
            <h3 className="mb-1 font-medium text-text-primary">Unsupported or undecodable files</h3>
            <p className="mb-2 text-xs text-text-secondary">
              Your browser cannot decode these formats, so they were not added. Converting them to MP3, M4A, FLAC, OGG, or WAV
              usually fixes this.
            </p>
            <ul className="max-h-32 space-y-1 overflow-y-auto text-xs text-text-muted">
              {outcome.unsupported.map((name) => (
                <li key={name} className="truncate">
                  {name}
                </li>
              ))}
            </ul>
          </div>
        )}
        {outcome.failed.length > 0 && (
          <div>
            <h3 className="mb-1 font-medium text-text-primary">Failed to import</h3>
            <ul className="max-h-32 space-y-1 overflow-y-auto text-xs text-text-muted">
              {outcome.failed.map((entry) => (
                <li key={entry.fileName} className="truncate">
                  {entry.fileName} — {entry.reason}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
      <div className="mt-5 flex justify-end">
        <button
          type="button"
          className="rounded-lg bg-accent-strong px-4 py-2 text-sm font-medium text-accent-contrast"
          onClick={onClose}
        >
          Got it
        </button>
      </div>
    </Modal>
  );
}

/** Runs an import and reports the outcome through a dialog + toast. */
export function useImportFlow() {
  const importItems = useLibraryStore((state) => state.importItems);
  const [outcome, setOutcome] = useState<ImportOutcome | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async (items: ImportItem[]) => {
    if (useLibraryStore.getState().importProgress) {
      toast("info", "An import is already running.");
      return;
    }
    if (items.length === 0) {
      toast("info", "No audio files were selected.");
      return;
    }
    setBusy(true);
    try {
      const result = await importItems(items);
      const skippedTotal = result.duplicatesSkipped + result.unsupported.length + result.failed.length;
      const updatedTotal = result.updated ?? 0;
      const reviewTotal = result.needsReview?.length ?? 0;
      if (result.added > 0 && skippedTotal === 0 && updatedTotal === 0 && reviewTotal === 0) {
        toast("success", `Added ${result.added} track${result.added === 1 ? "" : "s"} to your library.`);
      } else if (result.added === 0 && skippedTotal === 0 && updatedTotal > 0 && reviewTotal === 0) {
        toast("success", `Updated ${updatedTotal} existing track${updatedTotal === 1 ? "" : "s"}.`);
      } else if (skippedTotal > 0 || updatedTotal > 0 || reviewTotal > 0) {
        setOutcome(result);
      } else if (result.added === 0) {
        toast("info", "Nothing new was imported.");
      }
      if (result.sessionOnlyAdded > 0) {
        toast(
          "info",
          `${result.sessionOnlyAdded} track${result.sessionOnlyAdded === 1 ? "" : "s"} will need re-importing after you reload this app — enable “Keep copies of audio” in Settings to avoid that.`,
        );
      }
    } catch (error) {
      toast("error", error instanceof Error ? `Import failed: ${error.message}` : "Import failed.");
    } finally {
      setBusy(false);
    }
  };

  return { run, busy, outcome, dismissOutcome: () => setOutcome(null) };
}

/**
 * Import buttons with progressive enhancement (PRD §5): File System Access
 * picker + folder import where supported, `<input type="file">` fallback
 * elsewhere.
 */
export function ImportMusicButtons({ variant = "buttons" }: { variant?: "buttons" | "compact" }) {
  const { run, busy, outcome, dismissOutcome } = useImportFlow();
  const inputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const supportsPicker = !isMobileWeb() && fileSystemAccessSupported();
  const desktopRuntime = isTauriRuntime();

  const onPickFiles = async () => {
    if (desktopRuntime) {
      try {
        const desktopItems = await pickDesktopAudioFiles();
        if (desktopItems === null) return;
        await run(desktopItems);
      } catch {
        toast("error", "The file picker could not be opened.");
      }
      return;
    }
    if (supportsPicker) {
      try {
        const handles = await pickAudioFilesWithPicker();
        await run(handles);
      } catch (error) {
        if ((error as DOMException)?.name === "AbortError") return;
        toast("error", "The file picker could not be opened.");
      }
    } else {
      inputRef.current?.click();
    }
  };

  const onPickFolder = async () => {
    if (desktopRuntime) {
      try {
        const desktopItems = await pickDesktopAudioFolder();
        if (desktopItems === null) return;
        await run(desktopItems);
      } catch {
        toast("error", "The folder picker could not be opened.");
      }
      return;
    }
    try {
      const handles = await pickAudioFolderWithPicker();
      await run(handles);
    } catch (error) {
      if ((error as DOMException)?.name === "AbortError") return;
      toast("error", "The folder picker could not be opened.");
    }
  };

  const buttonClass =
    variant === "compact"
      ? "flex w-full items-center gap-2.5 px-3.5 py-2 text-left text-sm hover:bg-surface-hover"
      : "btn btn-primary";

  return (
    <div className={variant === "buttons" ? "flex flex-wrap items-center gap-2" : ""}>
      {/* Always rendered: the reliable fallback input, used when the picker
          API is unavailable and by assistive/automation flows. */}
      <input
        ref={inputRef}
        type="file"
        multiple
        accept={audioAcceptAttribute()}
        className="hidden"
        aria-hidden
        tabIndex={-1}
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          event.target.value = "";
          void run(files);
        }}
      />
      <input
        ref={folderInputRef}
        type="file"
        className="hidden"
        // Folder selection fallback (Chromium supports webkitdirectory on input)
        {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          event.target.value = "";
          void run(files);
        }}
      />
      <button type="button" className={buttonClass} onClick={onPickFiles} disabled={busy}>
        <ImportIcon size={variant === "compact" ? 17 : 18} />
        {variant === "compact" ? "Import music files" : "Import music"}
      </button>
      <button
        type="button"
        className={
          variant === "compact"
            ? "flex w-full items-center gap-2.5 px-3.5 py-2 text-left text-sm hover:bg-surface-hover"
            : "btn btn-secondary"
        }
        onClick={() => {
          if (desktopRuntime || supportsPicker || "showDirectoryPicker" in window) void onPickFolder();
          else folderInputRef.current?.click();
        }}
        disabled={busy}
      >
        <FolderIcon size={variant === "compact" ? 17 : 18} />
        {variant === "compact" ? "Import a folder" : "Folder"}
      </button>
      {outcome && <ImportOutcomeDialog outcome={outcome} onClose={dismissOutcome} />}
    </div>
  );
}

async function appendDroppedHandle(handle: FileSystemHandle, files: ImportItem[], depth = 0) {
  if (handle.kind === "file") {
    files.push(handle as FileSystemFileHandle);
  } else if (depth < 16) {
    for await (const [, child] of (handle as FileSystemDirectoryHandle).entries()) {
      await appendDroppedHandle(child, files, depth + 1);
    }
  }
}

export function ImportDrop() {
  const { run, outcome, dismissOutcome } = useImportFlow();
  const runRef = useRef(run);
  runRef.current = (items) => {
    if (useLibraryStore.getState().status !== "ready") {
      toast("info", "Wait for the library to finish loading, then drop the files again.");
      return Promise.resolve();
    }
    return run(items);
  };
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    let collecting = false;
    let disposed = false;
    const collectAndImport = async (collect: (items: ImportItem[]) => Promise<number>) => {
      if (collecting || useLibraryStore.getState().importProgress) {
        toast("info", "An import is already running.");
        return;
      }
      collecting = true;
      const items: ImportItem[] = [];
      try {
        const skipped = await collect(items);
        if (disposed) return;
        if (skipped > 0) toast("error", `${skipped} dropped item(s) were unsupported or could not be opened.`);
        if (items.length || skipped === 0) await runRef.current(items);
      } catch {
        if (!disposed) toast("error", "Dropped files could not be read.");
      } finally {
        collecting = false;
      }
    };

    if (isTauriRuntime()) {
      let unlisten: (() => void) | undefined;
      void import("@tauri-apps/api/webview").then(({ getCurrentWebview }) =>
        getCurrentWebview().onDragDropEvent(({ payload }) => {
          if (disposed) return;
          setDragging(payload.type === "enter" || payload.type === "over");
          if (payload.type === "drop") {
            void collectAndImport(async (items) => {
              let skipped = 0;
              for (const path of payload.paths) {
                try {
                  const found = await inspectDesktopAudioPaths([path], true);
                  items.push(...found);
                  if (!found.length) skipped++;
                } catch {
                  skipped++;
                }
              }
              return skipped;
            });
          }
        }),
      ).then((dispose) => {
        if (disposed) dispose();
        else unlisten = dispose;
      }).catch(() => undefined);
      return () => {
        disposed = true;
        unlisten?.();
      };
    }

    if (isMobileWeb()) return;
    const listeners = new AbortController();
    const options = { signal: listeners.signal };
    let depth = 0;
    const files = (event: DragEvent) => Array.from(event.dataTransfer?.types ?? []).includes("Files");
    const reset = () => {
      depth = 0;
      setDragging(false);
    };
    window.addEventListener("dragenter", (event) => {
      if (!files(event)) return;
      event.preventDefault();
      depth++;
      setDragging(true);
    }, options);
    window.addEventListener("dragover", (event) => {
      if (!files(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    }, options);
    window.addEventListener("dragleave", () => {
      if (depth > 0 && --depth === 0) reset();
    }, options);
    window.addEventListener("drop", (event) => {
      const data = event.dataTransfer;
      if (!data || !files(event)) return;
      event.preventDefault();
      reset();
      const droppedFiles = Array.from(data.files);
      const entries = Array.from(data.items ?? []).filter((item) => item.kind === "file");
      const handles = entries.map((entry) => {
        const item = entry as DataTransferItem & { getAsFileSystemHandle?: () => Promise<FileSystemHandle | null> };
        return {
          handle: item.getAsFileSystemHandle?.().catch(() => null),
          file: item.getAsFile?.(),
          isFolder: item.webkitGetAsEntry?.()?.isDirectory,
        };
      });
      void collectAndImport(async (items) => {
        if (!handles.length) {
          items.push(...droppedFiles);
          return 0;
        }
        let skipped = 0;
        for (const [index, entry] of handles.entries()) {
          try {
            const handle = await entry.handle;
            const file = entry.file ?? droppedFiles[index];
            if (handle) await appendDroppedHandle(handle, items);
            else if (file && !entry.isFolder) items.push(file);
            else skipped++;
          } catch {
            skipped++;
          }
        }
        return skipped;
      });
    }, options);
    window.addEventListener("blur", reset, options);
    return () => {
      disposed = true;
      listeners.abort();
    };
  }, []);

  return (
    <>
      {dragging && (
        <div className="pointer-events-none fixed inset-4 z-50 grid place-items-center rounded-xl border-2 border-dashed border-accent bg-surface/95">
          <p role="status" className="text-sm font-medium text-text-primary">Drop audio files or folders to import</p>
        </div>
      )}
      {outcome && <ImportOutcomeDialog outcome={outcome} onClose={dismissOutcome} />}
    </>
  );
}

/** Empty-library state (PRD §7.1) with privacy note. */
export function LibraryEmptyState() {
  return (
    <div className="flex flex-col items-center justify-center gap-4 rounded-tile border border-dashed px-6 py-16 text-center border-line">
      <div className="grid size-16 place-items-center rounded-2xl bg-surface-raised text-text-secondary" aria-hidden>
        <ImportIcon size={26} />
      </div>
      <div className="max-w-md space-y-1.5">
        <h2 className="text-lg font-semibold">Your library is empty</h2>
        <p className="text-sm text-text-secondary">
          Choose audio files from this device to start your library. MP3, M4A, FLAC, OGG, and WAV are supported where your
          browser can decode them.
        </p>
        <p className="text-xs text-text-muted">
          Your files stay on this device — nothing is uploaded. See{" "}
          <Link to="/settings" className="text-accent underline underline-offset-2">
            Settings
          </Link>{" "}
          for storage details.
        </p>
      </div>
      <ImportMusicButtons />
    </div>
  );
}
