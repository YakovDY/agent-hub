/**
 * FB-80: the session's background tasks, folded from the SDK stream's `system` messages (memory
 * only). `background_tasks_changed` is the full live list; a task that leaves it, a final
 * `task_updated` status or a `task_notification` ends it. Ambient and subagent-launched tasks are
 * marked `passive`. The order of the level list and the per-task events is not specified by the
 * SDK, so an ended task stays ended until a `task_started` names it again (a resumed task).
 */
import { BackgroundTasksFrame } from "./protocol/v1.ts";

const LIVE_MAX = 100;
const ENDED_MAX = 128;
const END_STATUSES: ReadonlySet<unknown> = new Set(["completed", "failed", "killed", "stopped"]);
const ID = BackgroundTasksFrame.shape.ended.element;

type Task = BackgroundTasksFrame["tasks"][number];

export class BackgroundTasks {
  /** The latest level list. */
  private level = new Map<string, Task>();
  private readonly ended = new Set<string>();
  /** The content of the last frame made, to send changes only. */
  private sent = JSON.stringify({ tasks: [], ended: [] });

  /** Takes one SDK `system` message; true when the frame's content changed. */
  take(message: unknown): boolean {
    const source = message as Record<string, unknown>;
    switch (source.subtype) {
      case "background_tasks_changed":
        this.replace(source.tasks);
        break;
      case "task_started":
        if (typeof source.task_id === "string") this.ended.delete(source.task_id);
        break;
      case "task_updated":
        if (END_STATUSES.has((source.patch as { status?: unknown } | undefined)?.status)) {
          this.end(source.task_id);
        }
        break;
      case "task_notification":
        if (END_STATUSES.has(source.status)) this.end(source.task_id);
        break;
      default:
        return false;
    }
    const next = JSON.stringify(this.content());
    if (next === this.sent) return false;
    this.sent = next;
    return true;
  }

  /** The current frame, or null when the stream has named no task. */
  frame(at: string): BackgroundTasksFrame | null {
    const content = this.content();
    if (content.tasks.length === 0 && content.ended.length === 0) return null;
    return { t: "background_tasks", ...content, at };
  }

  private content(): Pick<BackgroundTasksFrame, "tasks" | "ended"> {
    return {
      tasks: [...this.level.values()].filter((task) => !this.ended.has(task.id)),
      ended: [...this.ended],
    };
  }

  private replace(list: unknown): void {
    if (!Array.isArray(list)) return;
    const next = new Map<string, Task>();
    for (const item of list) {
      if (next.size >= LIVE_MAX) break;
      if (item === null || typeof item !== "object") continue;
      const row = item as Record<string, unknown>;
      const id = ID.safeParse(row.task_id);
      if (!id.success) continue;
      const passive = row.ambient === true || typeof row.parent_task_id === "string";
      next.set(id.data, {
        id: id.data,
        type: typeof row.task_type === "string" ? row.task_type.slice(0, 32) : "",
        ...(passive && { passive }),
      });
    }
    for (const id of this.level.keys()) {
      if (!next.has(id)) this.end(id);
    }
    this.level = next;
  }

  private end(id: unknown): void {
    const parsed = ID.safeParse(id);
    if (!parsed.success || this.ended.has(parsed.data)) return;
    this.ended.add(parsed.data);
    if (this.ended.size > ENDED_MAX) {
      const oldest = this.ended.values().next();
      if (!oldest.done) this.ended.delete(oldest.value);
    }
  }
}
