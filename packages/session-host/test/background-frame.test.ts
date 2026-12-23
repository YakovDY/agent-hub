/** FB-80: the host `background_tasks` frame, folded from the SDK stream (invented data). */
import { afterEach, describe, expect, it } from "vitest";
import { BackgroundTasks } from "../src/background.ts";
import { BackgroundTasksFrame, HostToCoreFrame } from "../src/protocol/v1.ts";
import { type HostClient, reconnect, startHost, type TestHost } from "./support.ts";

const hosts: TestHost[] = [];
const clients: HostClient[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => {});
  for (const h of hosts.splice(0)) await h.dispose();
});

const AT = "2026-12-23T00:00:00.000Z";
const task = (id: string, extra: Record<string, unknown> = {}) => ({
  task_id: id,
  task_type: "local_bash",
  description: "SECRET description",
  ...extra,
});
const level = (...tasks: unknown[]) => ({ subtype: "background_tasks_changed", tasks });
const updated = (id: string, status?: string) => ({
  subtype: "task_updated",
  task_id: id,
  patch: status ? { status, error: "SECRET" } : { is_backgrounded: true },
});

describe("FB-80 background tasks of a host", () => {
  it("lists ids and types only, and marks ambient and subagent-launched tasks passive", () => {
    const tasks = new BackgroundTasks();
    expect(tasks.frame(AT)).toBeNull();
    expect(
      tasks.take(
        level(
          task("b1"),
          task("b2", { ambient: true }),
          task("b3", { parent_task_id: "a1" }),
          task("bad id!"),
          null,
        ),
      ),
    ).toBe(true);
    const frame = tasks.frame(AT);
    expect(frame).toEqual({
      t: "background_tasks",
      tasks: [
        { id: "b1", type: "local_bash" },
        { id: "b2", type: "local_bash", passive: true },
        { id: "b3", type: "local_bash", passive: true },
      ],
      ended: [],
      at: AT,
    });
    expect(JSON.stringify(frame)).not.toContain("SECRET");
    expect(HostToCoreFrame.safeParse(frame).success).toBe(true);
  });

  it("ends a task that leaves the list, has a final status or a notification", () => {
    const tasks = new BackgroundTasks();
    tasks.take(level(task("b1"), task("b2"), task("b3")));
    expect(tasks.take(updated("b1"))).toBe(false);
    expect(tasks.take(updated("b1", "paused"))).toBe(false);
    expect(tasks.take(updated("b1", "completed"))).toBe(true);
    expect(tasks.take({ subtype: "task_notification", task_id: "b2", status: "stopped" })).toBe(
      true,
    );
    expect(tasks.take(level(task("b1"), task("b2")))).toBe(true);
    // A level read between the events and the removal does not revive an ended task.
    expect(tasks.frame(AT)).toMatchObject({ tasks: [], ended: ["b1", "b2", "b3"] });
    expect(tasks.take(level())).toBe(false);
    expect(tasks.take({ subtype: "init" })).toBe(false);
  });

  it("takes a resumed task back on task_started and bounds the ended ids", () => {
    const tasks = new BackgroundTasks();
    tasks.take(level(task("b1")));
    tasks.take(updated("b1", "failed"));
    expect(tasks.take({ subtype: "task_started", task_id: "b1" })).toBe(true);
    expect(tasks.frame(AT)).toMatchObject({ tasks: [{ id: "b1" }], ended: [] });
    for (let i = 0; i < 200; i += 1) tasks.take(updated(`k${i}`, "killed"));
    const frame = tasks.frame(AT);
    expect(frame?.ended).toHaveLength(128);
    expect(BackgroundTasksFrame.safeParse(frame).success).toBe(true);
  });
});

describe("FB-80 the host sends the frame", { timeout: 60_000 }, () => {
  it("sends each change and repeats the last state to a new connection", async () => {
    const h = await startHost({});
    hosts.push(h);
    const client = await h.connect();
    clients.push(client);
    await client.waitFor((f) => f.t === "ready");
    await client.command({ t: "message", text: "go [[bg]]", msgId: "msg_1" });
    await client.waitFor((f) => f.t === "turn" && f.phase === "ended", 25_000);
    const sent = client.frames.filter((f) => f.t === "background_tasks");
    expect(sent.map((f) => [f.tasks, f.ended])).toEqual([
      [[{ id: "bfake1", type: "local_bash" }], []],
      [[], ["bfake1"]],
    ]);
    await client.close();
    const next = await reconnect(h, clients);
    const replayed = await next.waitFor((f) => f.t === "background_tasks");
    expect(replayed).toMatchObject({ tasks: [], ended: ["bfake1"] });
  });
});
