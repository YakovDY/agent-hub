/**
 * FB-73 S3, FB-49 P7: a launch option field drawn from a provider's `choice` descriptor. A
 * field-style trigger opens a popover of radio rows, each with a one-line explanation; a click
 * commits and closes. Labels and help come from the provider's texts (the code when it has none).
 */
import type { OptionDescriptor } from "@agent-hub/contract";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { t } from "../i18n/uk.ts";
import { providerText, type WebProvider } from "../providers/capabilities.ts";
import { ChipPopover } from "./ChipPopover.tsx";

export interface FieldOption {
  value: string;
  label: string;
  hint: string;
}

/** The value a descriptor starts at: its default, or "" (the agent's own settings) when null. */
export function optionInitial(descriptor: OptionDescriptor): string {
  return descriptor.default ?? "";
}

/**
 * The entries of a choice descriptor: the choices, preceded by the "agent's own settings" entry
 * (value "") when the descriptor's default is null. That entry reads `<labelCode>.default` and
 * `<labelCode>.default.help`, else the generic words.
 */
export function optionEntries(descriptor: OptionDescriptor, provider: WebProvider): FieldOption[] {
  const entries: FieldOption[] = descriptor.choices.map((choice) => ({
    value: choice.value,
    label: providerText(provider, choice.labelCode) ?? choice.labelCode,
    hint: choice.helpCode === undefined ? "" : (providerText(provider, choice.helpCode) ?? ""),
  }));
  if (descriptor.default !== null) return entries;
  return [
    {
      value: "",
      label:
        providerText(provider, `${descriptor.labelCode}.default`) ?? t("launch.option.default"),
      hint: providerText(provider, `${descriptor.labelCode}.default.help`) ?? "",
    },
    ...entries,
  ];
}

/** One launch option of the provider as a field. */
export function OptionField({
  descriptor,
  provider,
  value,
  onChange,
  disabled = false,
}: {
  descriptor: OptionDescriptor;
  provider: WebProvider;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  return (
    <OptionPicker
      options={optionEntries(descriptor, provider)}
      value={value}
      onChange={onChange}
      label={providerText(provider, descriptor.labelCode) ?? descriptor.labelCode}
      disabled={disabled}
    />
  );
}

export function OptionPicker({
  options,
  value,
  onChange,
  label,
  disabled = false,
}: {
  options: ReadonlyArray<FieldOption>;
  value: string;
  onChange: (value: string) => void;
  label: string;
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
    if (!open) return;
    // The popover is placed (and visible) one frame after it opens.
    const frame = requestAnimationFrame(() => rows.current[selectedAtOpen.current]?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open]);
  const close = useCallback(() => setOpen(false), []);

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
        {current?.hint ? <span className="option-sub">{current.hint}</span> : null}
        <span className="option-caret" aria-hidden="true">
          ▾
        </span>
      </button>
      {/* FB-127: in the top-level layer, always wholly inside the window. */}
      <ChipPopover
        open={open}
        onClose={close}
        anchor={trigger}
        root={root}
        direction="down"
        closeOnFocusOut
      >
        <div
          id={popId}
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
                {option.hint ? <span>{option.hint}</span> : null}
              </button>
            ))}
          </div>
        </div>
      </ChipPopover>
    </div>
  );
}
