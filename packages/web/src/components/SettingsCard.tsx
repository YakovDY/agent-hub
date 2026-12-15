import type { ReactNode } from "react";

/**
 * One section of a settings page as a card (FB-43): the `h2` and an optional note in the card
 * head, the content in the body and an optional foot for a reset or a secondary action.
 */
export function SettingsCard({
  title,
  note,
  actions,
  foot,
  flush = false,
  children,
}: {
  title: string;
  /** Small muted text at the head's far end. */
  note?: string;
  /** Ghost buttons at the head's end (a table/chart toggle). */
  actions?: ReactNode;
  foot?: ReactNode;
  /** The body has no padding or gap (a list with its own row dividers). */
  flush?: boolean;
  children: ReactNode;
}) {
  return (
    <section className="card settings-card" aria-label={title}>
      <div className="card-head">
        <h2>{title}</h2>
        {note !== undefined && <span className="card-note muted">{note}</span>}
        {actions !== undefined && <div className="card-actions">{actions}</div>}
      </div>
      <div className={flush ? "card-body card-body-flush" : "card-body"}>{children}</div>
      {foot !== undefined && <div className="card-foot">{foot}</div>}
    </section>
  );
}
