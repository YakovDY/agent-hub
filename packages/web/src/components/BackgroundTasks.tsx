import type { BackgroundTask, Session } from "@agent-hub/contract";
import { formatDuration, formatTime } from "../i18n/format.ts";
import { openLabel, t } from "../i18n/uk.ts";
import { useNow } from "./SessionRow.tsx";

/**
 * FB-54: the status text of a session whose activity is `waiting_background`: "чекає фонову
 * задачу", with the count when there is more than one. Null for any other activity.
 */
export function backgroundWaitText(
  session: Pick<Session, "activity" | "backgroundTasks">,
): string | null {
  if (session.activity.kind !== "waiting_background") return null;
  const n = session.backgroundTasks?.length ?? 0;
  return n > 1 ? t("activity.waitingBackgroundMany", { n }) : t("activity.waiting_background");
}

/** The kind label of a task ("Команда", "Монітор", "Пробудження"); another kind reads generically. */
export function backgroundKindLabel(kind: string): string {
  const known = openLabel("background.kind", kind);
  return known === kind ? t("background.kind.other") : known;
}

/**
 * One task's timing: "о 14:05" for a scheduled wake (`wakeAt`), else the running time since the
 * core first saw it.
 */
export function backgroundTiming(task: BackgroundTask, now: number): string {
  if (task.wakeAt !== null) return t("background.wakeAt", { time: formatTime(task.wakeAt) });
  return t("background.running", { time: formatDuration(now - Date.parse(task.since)) });
}

/**
 * FB-54: the session's background tasks, each with its kind, description and timing. Renders
 * nothing for an empty list. Descriptions are model-written text and render as text only.
 */
export function BackgroundTasks({
  tasks,
  now: given,
}: {
  tasks: readonly BackgroundTask[] | undefined;
  /** The caller's clock (the sidebar's); absent: the component keeps its own. */
  now?: number;
}) {
  const own = useNow(5000);
  const now = given ?? own;
  if (!tasks || tasks.length === 0) return null;
  return (
    <details className="background-tasks">
      <summary>{t("background.heading", { n: tasks.length })}</summary>
      <ul>
        {tasks.map((task) => (
          <li key={task.id}>
            <span className="background-kind">{backgroundKindLabel(task.kind)}</span>
            {task.description !== "" && (
              <span className="background-description"> · {task.description}</span>
            )}
            <span className="background-timing muted small"> · {backgroundTiming(task, now)}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}
