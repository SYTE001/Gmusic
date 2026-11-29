import { useRef, type KeyboardEvent as ReactKeyboardEvent } from "react";

/**
 * Monochrome segmented control (redesign reference 4). The selected segment
 * lifts to the raised surface with a soft shadow; unselected segments stay
 * muted. Used for theme choice (Light / Dark / System) wherever a small set
 * of exclusive options needs a compact, touch-friendly control.
 *
 * Keyboard: arrow keys move selection and focus with wrap-around and a
 * roving tabindex (only the selected segment is tabbable), matching the
 * radiogroup pattern (Phase 8C).
 */
export function SegmentedControl<T extends string>({
  value,
  onChange,
  onClickOption,
  options,
  label,
}: {
  value: T;
  onChange: (value: T) => void;
  onClickOption?: (value: T, origin: { x: number; y: number }) => void;
  options: readonly { value: T; label: string }[];
  label: string;
}) {
  const groupRef = useRef<HTMLDivElement>(null);

  const selectAndFocus = (nextValue: T) => {
    onChange(nextValue);
    const buttons = groupRef.current?.querySelectorAll<HTMLButtonElement>('[role="radio"]');
    const targetIndex = options.findIndex((option) => option.value === nextValue);
    if (buttons && targetIndex >= 0) buttons[targetIndex]?.focus();
  };

  const onKeyDown = (event: ReactKeyboardEvent) => {
    if (
      event.key !== "ArrowLeft" &&
      event.key !== "ArrowRight" &&
      event.key !== "ArrowUp" &&
      event.key !== "ArrowDown"
    ) {
      return;
    }
    event.preventDefault();
    const delta = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : -1;
    const currentIndex = options.findIndex((option) => option.value === value);
    const next = options[(currentIndex + delta + options.length) % options.length];
    if (next) selectAndFocus(next.value);
  };

  return (
    <div
      ref={groupRef}
      role="radiogroup"
      aria-label={label}
      onKeyDown={onKeyDown}
      className="flex rounded-lg bg-surface-hover p-0.5"
    >
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={selected ? 0 : -1}
            className={`rounded-md px-3 py-1 text-xs font-medium transition-colors sm:text-sm ${
              selected
                ? "bg-surface-raised text-text-primary shadow-sm"
                : "text-text-secondary hover:text-text-primary"
            }`}
            onClick={event => onClickOption ? onClickOption(option.value, { x: event.clientX, y: event.clientY }) : onChange(option.value)}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
