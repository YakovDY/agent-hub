/**
 * E03 story 5, criterion 3: the desktop notification shows ≤5 s after the agent's prompt
 * started waiting. A listened test API with the fake session host (`[[perm]]` opens a Bash
 * permission prompt), a paired device on the event socket, and the web client's own
 * `DesktopNotifier` (mocked service worker registration, window unfocused, notifications on)
 * fed with the `attention.opened` frame as it arrives. No `claude` runs here.
 */
import { fileURLToPath } from "node:url";
import {
  EventEnvelope,
  EventTypes,
  ProjectsRegisterAccepted,
  SessionsLaunchAccepted,
} from "@agent-hub/contract";
import { afterEach, describe, expect, it } from "vitest";
import { t } from "../../../web/src/i18n/uk.ts";
import { DesktopNotifier, NOTIFICATION_TITLE } from "../../../web/src/notify/desktop.ts";
import { createTestApi, type TestApi } from "../support/api.ts";
import { newCommandId } from "../support/device-client.ts";
import { createSandbox, type Sandbox } from "../support/sandbox.ts";
import { authed, signedIn } from "../support/ws.ts";

const FAKE_HOST = fileURLToPath(new URL("../support/fake-host.mjs", import.meta.url));

let api: TestApi | null = null;
let sandbox: Sandbox | null = null;

function hostPids(test: TestApi): number[] {
  return test.logLines.flatMap((line) => {
    const parsed = JSON.parse(line) as { event?: string; hostPid?: number | null };
    return parsed.event === "host_spawned" && typeof parsed.hostPid === "number"
      ? [parsed.hostPid]
      : [];
  });
}

afterEach(async () => {
  if (api) {
    for (const pid of hostPids(api)) {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        // gone
      }
    }
    await api.close();
  }
  sandbox?.remove();
  api = null;
  sandbox = null;
});

describe("desktop notification timing (E03 story 5, criterion 3)", { timeout: 30_000 }, () => {
  it("shows the notification ≤1 s after attention.opened and ≤5 s after the wait started", async () => {
    sandbox = createSandbox("api-notify-timing");
    api = await createTestApi({
      listen: true,
      homeDir: sandbox.dir("home"),
      launcher: { sessionHostEntry: FAKE_HOST, launchTimeoutMs: 5000 },
    });
    const device = await signedIn(api, "Desk Mac");
    const registered = await device.command("projects.register", {
      commandId: newCommandId(),
      path: sandbox.dir("home/proj"),
    });
    const project = ProjectsRegisterAccepted.parse(registered.body).result.project;
    const { socket } = await authed(api, device.token ?? "");

    const shown: Array<{ title: string; options: NotificationOptions; at: number }> = [];
    const notifier = new DesktopNotifier({
      enabled: () => true,
      permission: () => "granted",
      focused: () => false,
      registration: async () => ({
        showNotification: async (title: string, options: NotificationOptions = {}) => {
          shown.push({ title, options, at: Date.now() });
        },
        getNotifications: async () => [],
      }),
      projectName: (projectId) => (projectId === project.projectId ? project.name : null),
    });
    let frameAt = 0;
    let handled: Promise<void> | null = null;
    socket.ws.addEventListener("message", (message) => {
      const parsed = EventEnvelope.safeParse(JSON.parse(String(message.data)));
      if (!parsed.success || parsed.data.type !== EventTypes.attentionOpened) return;
      frameAt = Date.now();
      handled = notifier.handle(parsed.data);
    });

    const started = Date.now();
    const launched = await device.command("sessions.launch", {
      commandId: newCommandId(),
      projectId: project.projectId,
      prompt: "[[perm]]",
    });
    const sessionId = SessionsLaunchAccepted.parse(launched.body).result.sessionId;
    const opened = EventEnvelope.parse(
      await socket.next((frame) => (frame as { type?: string }).type === "attention.opened", 5000),
    );
    expect((opened.data as { attention: { sessionId: string } }).attention.sessionId).toBe(
      sessionId,
    );
    await handled;

    expect(shown).toHaveLength(1);
    const [notification] = shown;
    if (!notification) throw new Error("no notification");
    // The request opens ≤2 s after the wait started (story 1), the client shows it ≤1 s later.
    expect(frameAt - started).toBeLessThan(2000);
    expect(notification.at - frameAt).toBeLessThan(1000);
    expect(notification.at - started).toBeLessThan(5000);
    // Content-free: the project name and the kind only.
    expect(notification.title).toBe(NOTIFICATION_TITLE);
    expect(notification.options.body).toBe(`${project.name} · ${t("notify.kind.permission")}`);
    const text = JSON.stringify(notification);
    for (const secret of ["fake-perm.txt", "Bash", "touch", sessionId]) {
      expect(text).not.toContain(secret);
    }
    socket.ws.close();
  });
});
