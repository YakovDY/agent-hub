import { type ReactNode, useState } from "react";
import { readAsleepOpen, writeAsleepOpen } from "../state/idle-settings.ts";

/**
 * FB-50: a project's asleep sessions folded into one row at the bottom of its list ("Сплячі
 * (N)"), expandable in place. The open state is remembered per project on this device
 * (`localStorage`, closed when it cannot be read). A disclosure button: Enter and Space toggle.
 */
export function AsleepGroup({
  projectId,
  label,
  className,
  children,
}: {
  projectId: string;
  label: string;
  className?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(() => readAsleepOpen(projectId));
  return (
    <li
      className={className === undefined ? "asleep-group" : `asleep-group ${className}`}
      data-project-id={projectId}
    >
      <button
        type="button"
        className="asleep-toggle"
        aria-expanded={open}
        onClick={() => {
          writeAsleepOpen(projectId, !open);
          setOpen(!open);
        }}
      >
        <span className="asleep-caret" aria-hidden="true">
          {open ? "▾" : "▸"}
        </span>
        {label}
      </button>
      {open && children}
    </li>
  );
}
