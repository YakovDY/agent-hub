/**
 * FB-115 (gated: `AGENT_HUB_E2E=1`, run with `--no-file-parallelism`): one hub agent with a real
 * `claude` (haiku, three short turns). After its second turn the session carries the message the
 * agent proposes; a switched permission mode stores none of it in the database; the next message
 * takes it away. Where Chrome is found, the hub's page offers it in the empty composer and Tab
 * puts it there without sending. `AGENT_HUB_E2E_SHOTS=<dir>` keeps pictures of the page.
 */
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AdminPairingCode,
  ProjectsRegisterAccepted,
  type Session,
  SessionsLaunchAccepted,
} from "@agent-hub/contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Cdp } from "./memory/cdp.ts";
import { type DevCore, startDevCore } from "./support/dev-core.ts";
import { hookSettings } from "./support/hook-settings.ts";
import { adminRequest, HubClient } from "./support/hub-client.ts";
import { claudeBin, e2eDir } from "./support/paths.ts";

const ENABLED = process.env.AGENT_HUB_E2E === "1";
const TURN_MS = 120_000;
const CHROME = [
  process.env.AGENT_HUB_CHROME,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
].find((path) => path !== undefined && existsSync(path));

async function until<T>(
  what: string,
  ms: number,
  check: () => Promise<T | null> | T | null,
): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value !== null) return value;
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

async function openChrome(chrome: string, url: string) {
  const profile = mkdtempSync(join(tmpdir(), "ah-suggest-chrome-"));
  const child = spawn(
    chrome,
    [
      "--headless=new",
      `--user-data-dir=${profile}`,
      "--remote-debugging-port=0",
      "--no-first-run",
      "--no-default-browser-check",
      "--use-mock-keychain",
      "--password-store=basic",
      "--disable-background-networking",
      "--disable-component-update",
      "--window-size=1200,900",
      url,
    ],
    { stdio: "ignore" },
  );
  const port = await until("Chrome's port", 15_000, () => {
    try {
      return Number(readFileSync(join(profile, "DevToolsActivePort"), "utf8").split("\n")[0]);
    } catch {
      return null;
    }
  });
  const target = await until("Chrome's page", 15_000, async () => {
    const list = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as Array<{
      type: string;
      webSocketDebuggerUrl: string;
    }>;
    return list.find((entry) => entry.type === "page") ?? null;
  });
  const cdp = await Cdp.connect(target.webSocketDebuggerUrl);
  await cdp.send("Page.enable");
  return {
    cdp,
    async close() {
      cdp.close();
      const gone = new Promise((resolve) => child.once("exit", resolve));
      child.kill("SIGTERM");
      await gone;
      rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    },
  };
}

describe.skipIf(!ENABLED)(
  "the proposed next message of a hub agent (real claude, haiku)",
  { timeout: 600_000 },
  () => {
    let core: DevCore | undefined;
    let home: string;
    let client: HubClient;
    let projectId: string;
    let sessionId = "";

    async function session(): Promise<Session | undefined> {
      return (await client.snapshot()).sessions.find((s) => s.sessionId === sessionId);
    }

    function turnsEnded(): number {
      const dir = join(home, "logs");
      return readdirSync(dir)
        .filter((name) => name.startsWith(`host-${sessionId}-`))
        .flatMap((name) => readFileSync(join(dir, name), "utf8").split("\n"))
        .filter((line) => line.includes('"turn_ended"')).length;
    }

    async function say(text: string): Promise<void> {
      const before = turnsEnded();
      const sent = await client.command("sessions.sendMessage", { sessionId, text });
      expect(sent.status).toBe(200);
      await until("the turn ends", TURN_MS, () => (turnsEnded() > before ? true : null));
    }

    const proposed = () =>
      until("a suggestion", 20_000, async () => (await session())?.suggestion ?? null);

    beforeAll(async () => {
      const project = e2eDir("suggestion-a");
      writeFileSync(join(project, "CLAUDE.md"), "# suggestion-a (agent-hub e2e sandbox)\n");
      home = mkdtempSync("/tmp/ah-e2e-");
      mkdirSync(join(project, ".claude"), { recursive: true });
      writeFileSync(
        join(project, ".claude", "settings.local.json"),
        `${JSON.stringify(hookSettings(home, {}), null, 2)}\n`,
      );
      core = await startDevCore(
        { claudeBin: claudeBin(), pollIdleMs: 2000, pollBusyMs: 2000 },
        { home },
      );
      client = await HubClient.pair(core.baseUrl, core.adminSock);
      const registered = await client.command("projects.register", { path: project });
      projectId = ProjectsRegisterAccepted.parse(registered.body).result.project.projectId;
    });

    afterAll(async () => {
      if (sessionId) {
        await client.command("sessions.stop", { sessionId, interrupt: true }).catch(() => {});
        await until("the host is gone", 12_000, async () =>
          (await session())?.live === true ? null : true,
        ).catch(() => {});
      }
      await core?.dispose();
    });

    it("arrives after a turn, is stored nowhere and goes with the next message", async () => {
      const launched = await client.command("sessions.launch", {
        projectId,
        prompt:
          "Propose a three-step plan (short lines) for a hello-world CLI in Node. Use no tools. End by asking whether to write the code.",
        title: "E2E suggestion",
        permissionMode: "default",
        model: "haiku",
      });
      expect(launched.status).toBe(200);
      sessionId = SessionsLaunchAccepted.parse(launched.body).result.sessionId;
      await until("the first turn ends", TURN_MS, () => (turnsEnded() > 0 ? true : null));
      await say("Show the code in chat in at most 8 lines. Then offer to add a unit test.");
      const first = await proposed();

      const switched = await client.command("sessions.setPermissionMode", {
        sessionId,
        mode: "acceptEdits",
      });
      expect(switched.status).toBe(200);
      for (const name of readdirSync(home).filter((file) => /\.db(-wal)?$/.test(file))) {
        expect(readFileSync(join(home, name)).includes(first.text), name).toBe(false);
      }

      const sent = await client.command("sessions.sendMessage", {
        sessionId,
        text: "Show the unit test in at most 8 lines, then offer to run it.",
      });
      expect(sent.status).toBe(200);
      await until("the old suggestion is gone", 10_000, async () =>
        (await session())?.suggestion?.at === first.at ? null : true,
      );
      expect((await proposed()).at).not.toBe(first.at);
    });

    it.skipIf(CHROME === undefined)("is offered by the page and taken with Tab", async () => {
      const { text } = await proposed();
      const { baseUrl, adminSock } = core as DevCore;
      const { code } = AdminPairingCode.parse(
        (await adminRequest(adminSock, "POST", "/admin/v1/pairing-codes")).body,
      );
      const browser = await openChrome(CHROME as string, `${baseUrl}/pair#code=${code}`);
      const { cdp } = browser;
      const shots = process.env.AGENT_HUB_E2E_SHOTS;
      const shot = async (name: string) => {
        if (!shots) return;
        const { data } = (await cdp.send("Page.captureScreenshot")) as { data: string };
        writeFileSync(join(shots, `${name}.png`), Buffer.from(data, "base64"));
      };
      const sees = (what: string, expression: string) =>
        until(what, 15_000, async () =>
          (await cdp.evaluate<boolean>(`Boolean(${expression})`)) ? true : null,
        );
      const key = async (name: string, code: number) => {
        for (const type of ["rawKeyDown", "keyUp"]) {
          await cdp.send("Input.dispatchKeyEvent", {
            type,
            key: name,
            code: name,
            windowsVirtualKeyCode: code,
          });
        }
      };
      const area = `document.querySelector(".composer textarea")`;
      try {
        await sees("the pairing form", `document.querySelector("form button[type=submit]")`);
        await cdp.evaluate(`document.querySelector("form button[type=submit]").click()`);
        await sees("paired", `location.pathname === "/"`);
        await cdp.send("Page.navigate", { url: `${baseUrl}/sessions/${sessionId}` });
        await sees("the suggestion", `${area}?.placeholder === ${JSON.stringify(text)}`);
        await cdp.evaluate(`${area}.focus()`);
        await shot("offered");
        const turns = turnsEnded();
        await key("Tab", 9);
        await sees("the text in the field", `${area}.value === ${JSON.stringify(text)}`);
        expect(await cdp.evaluate(`document.activeElement === ${area}`)).toBe(true);
        await shot("taken");
        // Native undo takes it out again; a taken suggestion is not offered twice.
        await cdp.evaluate(`document.execCommand("undo")`);
        await sees("undone", `${area}.value === ""`);
        expect(await cdp.evaluate(`${area}.placeholder === ${JSON.stringify(text)}`)).toBe(false);
        await key("Tab", 9);
        expect(await cdp.evaluate(`document.activeElement === ${area}`)).toBe(false);
        expect(turnsEnded()).toBe(turns);
        // The draft of the taken text is saved 300 ms late: the phone's page shares its storage.
        await sees("no draft", `localStorage.getItem("agent-hub:draft:${sessionId}") === null`);
        // Another device still has it: the phone's page, by its button.
        await cdp.send("Emulation.setDeviceMetricsOverride", {
          width: 390,
          height: 844,
          deviceScaleFactor: 2,
          mobile: true,
        });
        await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true });
        await cdp.send("Page.navigate", { url: `${baseUrl}/m/s/${sessionId}` });
        await sees("the phone's button", `document.querySelector(".suggestion-take")`);
        await shot("phone");
        await cdp.evaluate(`document.querySelector(".suggestion-take").click()`);
        await sees("the text on the phone", `${area}.value === ${JSON.stringify(text)}`);
        await shot("phone-taken");
      } catch (error) {
        await shot("failed");
        throw error;
      } finally {
        await browser.close();
      }
    });
  },
);
