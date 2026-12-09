import { useId } from "react";

/**
 * The shared on/off switch (FB-29): a native button with `role="switch"`, so Space and Enter
 * toggle it. It always has an accessible name: the visible `label` (clicking the text toggles
 * too) or, for a text-less switch, `ariaLabel`.
 */
export function Toggle({
  checked,
  onChange,
  label,
  ariaLabel,
  disabled = false,
  labelFirst = false,
  className,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  /** Visible text beside the switch. */
  label?: string;
  /** The name when there is no visible `label`. */
  ariaLabel?: string;
  disabled?: boolean;
  /** Put the visible text before the switch ("Десктоп: ⬤"). */
  labelFirst?: boolean;
  className?: string;
}) {
  const labelId = useId();
  const named = label !== undefined;
  const button = (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      className="toggle"
      disabled={disabled}
      {...(named ? { "aria-labelledby": labelId } : { "aria-label": ariaLabel ?? "" })}
      onClick={() => onChange(!checked)}
    >
      <span className="toggle-track" aria-hidden="true">
        <span className="toggle-knob" />
      </span>
    </button>
  );
  if (!named) return className === undefined ? button : <span className={className}>{button}</span>;
  const text = (
    <span id={labelId} className="toggle-text">
      {label}
    </span>
  );
  return (
    <span className={className === undefined ? "toggle-field" : `toggle-field ${className}`}>
      {labelFirst ? text : null}
      {button}
      {labelFirst ? null : text}
    </span>
  );
}
