/**
 * FB-73 S3: the permission-mode option field. A field-style trigger opens a popover of radio rows,
 * each with a one-line explanation; a click commits and closes. Bypass is never offered.
 */
import { useEffect, useId, useRef, useState } from "react";
import { t } from "../i18n/uk.ts";

export interface PermissionOption<V extends string> {
  value: V;
  label: string;
  hint: string;
}

export function PermissionPicker<V extends string>({
  options,
  value,
  onChange,
  label = t("launch.permLabel"),
  disabled = false,
}: {
  options: ReadonlyArray<PermissionOption<V>>;
  value: V;
  onChange: (value: V) => void;
  label?: string;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const rows = useRef<Array<HTMLButtonElement | null>>([]);
  const popId = useId();
  const selected = Math.max(
    0,
    options.findIndex((o) => o.value === value),
  );
  const current = options[selected];

  // Focus the chosen row when the popover opens (not when the choice changes).
  const selectedAtOpen = useRef(selected);
  selectedAtOpen.current = selected;
  useEffect(() => {
    if (open) rows.current[selectedAtOpen.current]?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const away = (event: Event) => {
      if (root.current && event.target instanceof Node && !root.current.contains(event.target))
        setOpen(false);
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("focusin", away);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("focusin", away);
    };
  }, [open]);

  function move(from: number, step: number) {
    const next = (from + step + options.length) % options.length;
    rows.current[next]?.focus();
  }

  return (
    <div className="picker" ref={root}>
      <button
        ref={trigger}
        type="button"
        className="option-field"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? popId : undefined}
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
      >
        <span className="option-label">{label}</span>
        <span className="option-value">{current?.label}</span>
        <span className="option-sub">{current?.hint}</span>
        <span className="option-caret" aria-hidden="true">
          ▾
        </span>
      </button>
      {open && (
        <div
          id={popId}
          className="picker-popover"
          role="dialog"
          aria-label={label}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              setOpen(false);
              trigger.current?.focus();
            }
          }}
        >
          <div className="picker-pop" role="radiogroup" aria-label={label}>
            {options.map((option, index) => (
              // biome-ignore lint/a11y/useSemanticElements: a two-line button row with the radio pattern
              <button
                key={option.value}
                ref={(node) => {
                  rows.current[index] = node;
                }}
                type="button"
                role="radio"
                aria-checked={option.value === value}
                tabIndex={index === selected ? 0 : -1}
                className="picker-row"
                onClick={() => {
                  onChange(option.value);
                  setOpen(false);
                  trigger.current?.focus();
                }}
                onKeyDown={(event) => {
                  const step =
                    event.key === "ArrowDown" || event.key === "ArrowRight"
                      ? 1
                      : event.key === "ArrowUp" || event.key === "ArrowLeft"
                        ? -1
                        : 0;
                  if (step === 0) return;
                  event.preventDefault();
                  move(index, step);
                }}
              >
                {option.label}
                <span>{option.hint}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
