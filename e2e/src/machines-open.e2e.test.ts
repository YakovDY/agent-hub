/**
 * FB-116 (AD-130): from the page of one hub to the hub of another, in headless Chrome. Three real
 * cores from source on loopback: A is linked to B (which lets it open its page), B to C. B has
 * the reference plugin and its fake agent. Skipped without Chrome; needs a built web client. NO
 * real `claude` runs, no tunnel, never the user's hub. `AGENT_HUB_E2E_SHOTS=<dir>` keeps pictures
 * of the computers card, the menu, the rights dialog and the panel of a silent core.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { AdminPairingCode, MachineList, PairRequestList } from "@agent-hub/contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Cdp } from "./memory/cdp.ts";
import { type DevCore, startDevCore } from "./support/dev-core.ts";
import { adminRequest, HubClient } from "./support/hub-client.ts";
import { e2eDir, REPO_ROOT } from "./support/paths.ts";

const PLUGIN = join(REPO_ROOT, "examples", "provider-reference", "plugin.ts");
const FAKE_AGENT = join(REPO_ROOT, "examples", "provider-reference", "fake-agent.ts");
const CHROME = [
  process.env.AGENT_HUB_CHROME,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
].find((path) => path !== undefined && existsSync(path));

async function until<T>(what: string, check: () => Promise<T> | T, ms = 30_000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value as NonNullable<T>;
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
}

/** The fake agent as its own process; `session` tells it to report one. */
async function startAgent() {
  const dir = mkdtempSync(join(tmpdir(), "ah-ag-"));
  const socket = join(dir, "a.sock");
  const child = spawn(process.execPath, [FAKE_AGENT, "--socket", socket, "--exit-with-parent"], {
    stdio: ["pipe", "pipe", "inherit"],
  });
  await new Promise<void>((resolve) => child.stdout?.once("data", () => resolve()));
  return {
    socket,
    async session(cwd: string, title: string): Promise<void> {
      const { createConnection } = await import("node:net");
      const link = createConnection(socket);
      await new Promise((resolve) => link.once("connect", resolve));
      const answered = new Promise((resolve) => link.once("data", resolve));
      const event = { ev: "session", id: "s1", cwd, status: "idle", title };
      link.write(`${JSON.stringify({ rid: 1, cmd: "script.emit", event })}\n`);
      await answered;
      link.destroy();
    },
    stop(): void {
      child.kill();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

interface Tab {
  cdp: Cdp;
  sees(what: string, expression: string, ms?: number): Promise<unknown>;
  /** A real press of the mouse, so the browser takes it for the user's. */
  press(selector: string, text?: string): Promise<void>;
  go(url: string): Promise<void>;
  /** Moves inside the loaded page: every full load signs in anew, and those are rate limited. */
  show(path: string): Promise<void>;
}

async function openChrome(chrome: string) {
  const profile = mkdtempSync(join(tmpdir(), "ah-open-chrome-"));
  const child: ChildProcess = spawn(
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
      "about:blank",
    ],
    { stdio: "ignore" },
  );
  const port = await until("Chrome's port", () => {
    try {
      return Number(readFileSync(join(profile, "DevToolsActivePort"), "utf8").split("\n")[0]);
    } catch {
      return 0;
    }
  });
  const seen = new Set<string>();
  const tabs: Cdp[] = [];

  /** The next page target that no `tab` call has taken yet. */
  async function tab(): Promise<Tab> {
    const target = await until("a new tab", async () => {
      const list = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as Array<{
        id: string;
        type: string;
        webSocketDebuggerUrl: string;
      }>;
      return list.find((entry) => entry.type === "page" && !seen.has(entry.id));
    });
    seen.add(target.id);
    const cdp = await Cdp.connect(target.webSocketDebuggerUrl);
    tabs.push(cdp);
    await cdp.send("Page.enable");
    const sees = (what: string, expression: string, ms?: number) =>
      until(what, () => cdp.evaluate<boolean>(`Boolean(${expression})`), ms);
    return {
      cdp,
      sees,
      async press(selector, text = "") {
        const found = `[...document.querySelectorAll(${JSON.stringify(selector)})].find((one) => one.textContent.includes(${JSON.stringify(text)}))`;
        await sees(`${selector} ${text}`, found);
        const at = await cdp.evaluate<{ x: number; y: number }>(
          `(() => { const one = ${found}; one.scrollIntoView({ block: "center" });
             const box = one.getBoundingClientRect();
             return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; })()`,
        );
        for (const type of ["mousePressed", "mouseReleased"]) {
          await cdp.send("Input.dispatchMouseEvent", {
            type,
            button: "left",
            clickCount: 1,
            ...at,
          });
        }
      },
      async go(url) {
        await cdp.send("Page.navigate", { url });
      },
      async show(path) {
        await cdp.evaluate(
          `history.pushState(null, "", ${JSON.stringify(path)}); dispatchEvent(new PopStateEvent("popstate"))`,
        );
      },
    };
  }

  return {
    tab,
    async close() {
      for (const cdp of tabs) cdp.close();
      const gone = new Promise((resolve) => child.once("exit", resolve));
      child.kill("SIGTERM");
      await gone;
      rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    },
  };
}

const SHOTS = process.env.AGENT_HUB_E2E_SHOTS;
const WIDTHS = { "1200": [1200, 900], "390": [390, 844], "320": [320, 640] } as const;
const THEMES = {
  light: "theme-clear mode-light",
  contrast: "theme-contrast mode-dark",
  warm: "theme-warm mode-light",
};

/**
 * Pictures of what the tab shows, in every theme at this width. This Mac's own name, which a
 * pairing request carries, is replaced before the picture is taken.
 */
async function shots(tab: Tab, name: string, width: keyof typeof WIDTHS, open?: () => unknown) {
  if (!SHOTS) return;
  const [w, h] = WIDTHS[width];
  const phone = width !== "1200";
  await tab.cdp.send("Emulation.setDeviceMetricsOverride", {
    width: w,
    height: h,
    deviceScaleFactor: phone ? 2 : 1,
    mobile: phone,
  });
  for (const [theme, classes] of Object.entries(THEMES)) {
    await tab.cdp.evaluate(`document.documentElement.className = ${JSON.stringify(classes)}`);
    // A new viewport's resize event would close a menu opened before it arrives.
    if (open) await new Promise((resolve) => setTimeout(resolve, 500));
    await open?.();
    await tab.cdp.evaluate(`(() => {
      const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let node = walk.nextNode(); node; node = walk.nextNode()) {
        const next = node.nodeValue.replaceAll(${JSON.stringify(hostname())}, "Studio Mac");
        if (next !== node.nodeValue) node.nodeValue = next;
      }
    })()`);
    await new Promise((resolve) => setTimeout(resolve, 150));
    const { data } = (await tab.cdp.send("Page.captureScreenshot")) as { data: string };
    writeFileSync(join(SHOTS, `${name}-${width}-${theme}.png`), Buffer.from(data, "base64"));
  }
  await tab.cdp.evaluate(`document.documentElement.className = "theme-clear"`);
}

interface Hub {
  core: DevCore;
  client: HubClient;
}

describe.skipIf(CHROME === undefined || process.platform === "win32")(
  "the page of another computer",
  { timeout: 200_000 },
  () => {
    let agent: Awaited<ReturnType<typeof startAgent>>;
    let browser: Awaited<ReturnType<typeof openChrome>>;
    let bin: string;
    let a: Hub;
    let b: Hub;
    let c: Hub;
    let page: Tab;
    let phone: Tab;
    /** A's name for B. */
    let pc: string;

    async function hub(config: Record<string, unknown>): Promise<Hub> {
      const core = await startDevCore(config);
      return { core, client: await HubClient.pair(core.baseUrl, core.adminSock) };
    }
    const machines = async (at: Hub) =>
      MachineList.parse((await at.client.http("GET", "/api/v1/machines")).body);
    const pairRequest = (at: Hub) =>
      until("a pair request", async () =>
        PairRequestList.parse((await at.client.http("GET", "/api/v1/pair/requests")).body).items.at(
          0,
        ),
      );
    async function answer(at: Hub, rights: string[]): Promise<void> {
      const { requestId } = await pairRequest(at);
      const done = await at.client.command("devices.answerPairRequest", {
        requestId,
        accept: true,
        rights,
      });
      expect(done.status, JSON.stringify(done.body)).toBe(200);
    }
    async function pair(from: Hub, to: Hub, label: string, rights: string[]): Promise<string> {
      const asked = await from.client.command("machines.pair", { origin: to.core.baseUrl, label });
      expect(asked.status, JSON.stringify(asked.body)).toBe(200);
      await answer(to, rights);
      return until("added", async () => (await machines(from)).items.at(-1)?.id);
    }

    beforeAll(async () => {
      const project = e2eDir("machines-open");
      bin = mkdtempSync(join(tmpdir(), "ah-bin-"));
      const claudeBin = join(bin, "claude");
      writeFileSync(claudeBin, "#!/bin/sh\necho '[]'\n");
      chmodSync(claudeBin, 0o755);
      agent = await startAgent();
      [a, b, c] = await Promise.all([
        hub({ claudeBin }),
        hub({
          configVersion: 2,
          providers: [PLUGIN],
          providerOptions: {
            reference: { agentSocket: agent.socket },
            claude: { claudeBin },
          },
        }),
        hub({ claudeBin }),
      ]);
      const registered = await b.client.command("projects.register", { path: project });
      expect(registered.status, JSON.stringify(registered.body)).toBe(200);
      await agent.session(project, "far away");
      await pair(b, c, "Studio WSL", []);
      pc = await pair(a, b, "Studio PC", ["projects", "gateway"]);
      await until("offered", async () => (await machines(a)).reachable?.[0]);
      await until("their session", async () =>
        (await a.client.snapshot()).sessions.some((one) => one.sessionId.startsWith(`${pc}:`)),
      );

      browser = await openChrome(CHROME as string);
      page = await browser.tab();
      const { code } = AdminPairingCode.parse(
        (await adminRequest(a.core.adminSock, "POST", "/admin/v1/pairing-codes")).body,
      );
      await page.go(`${a.core.baseUrl}/pair#code=${code}`);
      await page.press("form button[type=submit]");
      await page.sees("paired", `location.pathname === "/"`);
    }, 120_000);

    afterAll(async () => {
      await browser?.close();
      await Promise.all([a?.core.dispose(), b?.core.dispose(), c?.core.dispose()]);
      agent?.stop();
      if (bin) rmSync(bin, { recursive: true, force: true });
    });

    it("names each right a hub asks for", async () => {
      const asked = await c.client.command("machines.pair", { origin: a.core.baseUrl });
      expect(asked.status, JSON.stringify(asked.body)).toBe(200);
      await page.sees("the dialog", `document.querySelector(".pair-request")`);
      for (const width of ["1200", "390", "320"] as const) {
        await shots(page, "rights-pairing", width);
      }
      await answer(a, []);
      await page.sees("answered", `!document.querySelector(".pair-request")`);
      const there = await until(
        "linked",
        async () => (await machines(c)).items.find((one) => one.link === "online")?.id,
      );
      const wanted = await c.client.command("machines.requestRights", {
        id: there,
        rights: ["gateway"],
      });
      expect(wanted.status, JSON.stringify(wanted.body)).toBe(200);
      await page.sees("the request", `document.querySelector(".pair-request .rights-what")`);
      for (const width of ["1200", "320"] as const) await shots(page, "rights-request", width);
      expect((await c.client.command("machines.remove", { id: there })).status).toBe(200);
    });

    it("opens the other hub by one press, in the same session", async () => {
      await page.show(`/settings`);
      await page.sees("the card", `document.querySelector(".machines-reachable")`);
      const card = () =>
        page.cdp.evaluate(
          `document.querySelector(".machine-name")?.closest("section")?.scrollIntoView({ block: "start" })`,
        );
      await shots(page, "card", "1200", card);
      for (const width of ["390", "320"] as const) {
        await page.show(`/m/settings`);
        await page.sees("the phone's card", `document.querySelector(".machines-reachable")`);
        await shots(page, "card", width, card);
        await page.show(`/m/`);
        await page.sees("the phone's menu", `document.querySelector(".computers-menu")`);
        await shots(page, "menu", width, async () => {
          await page.cdp.evaluate(
            `document.querySelector(".computers-menu [aria-expanded=true]")?.click()`,
          );
          await page.press(".computers-menu .dropbutton-caret");
        });
      }
      // The offered computer, added through B: it says whose way it comes.
      const offered = (await machines(a)).reachable?.[0];
      const added = await a.client.command("machines.pair", { via: pc, coreId: offered?.coreId });
      expect(added.status, JSON.stringify(added.body)).toBe(200);
      await answer(c, ["projects", "gateway"]);
      await until("added through B", async () =>
        (await machines(a)).items.some((one) => one.via?.[0] === pc && one.link === "online"),
      );
      for (const width of ["1200", "320"] as const) {
        await page.show(`${width === "1200" ? "" : "/m"}/settings`);
        await page.sees("the road", `document.body?.textContent.includes("через Studio PC")`);
        await shots(page, "card-via", width, card);
      }
      await page.cdp.send("Emulation.clearDeviceMetricsOverride");

      // The header menu: the home list on the desktop, the main tabs on the phone.
      await page.show(`/`);
      await page.sees("the home header", `document.querySelector(".home-links .computers-menu")`);
      await shots(page, "menu", "1200", async () => {
        await page.cdp.evaluate(
          `document.querySelector(".computers-menu [aria-expanded=true]")?.click()`,
        );
        await page.press(".computers-menu .dropbutton-caret");
      });

      // The row of a computer in the settings opens it too.
      const rowMenu = async () => {
        await page.cdp.evaluate(
          `document.querySelector(".machines [aria-expanded=true]")?.click();
           document.querySelector(".machines .row-menu")?.scrollIntoView({ block: "center" })`,
        );
        // A menu closes on a scroll: let this one pass first.
        await new Promise((resolve) => setTimeout(resolve, 300));
        await page.press(".machines .row-menu .dropbutton-caret");
        await page.sees(
          "the entry",
          `[...document.querySelectorAll(".machines [role=menuitem]")].some((one) => one.textContent === "Відкрити")`,
        );
      };
      for (const width of ["1200", "390"] as const) {
        await page.show(`${width === "1200" ? "" : "/m"}/settings`);
        await page.sees(
          "the rows",
          `document.querySelector("${width === "1200" ? ".hub-sidebar" : ".phone"} .machines .row-menu")`,
        );
        await shots(page, "row-menu", width, rowMenu);
      }

      // Opens the panel and leaves it open: a press while the header still loads can miss.
      const tools = async () => {
        const open = `document.querySelector(".conversation-nav-open:not([hidden])")`;
        await page.sees("the tools", `document.querySelector(".nav-tools:not([disabled])")`);
        await page.cdp.evaluate(
          `document.querySelector(".nav-tools[aria-expanded=true]")?.click()`,
        );
        await until("the open tools", async () => {
          if (!(await page.cdp.evaluate(`Boolean(${open})`))) await page.press(".nav-tools");
          await new Promise((resolve) => setTimeout(resolve, 700));
          return page.cdp.evaluate<boolean>(`Boolean(${open})`);
        });
        await page.sees("the way there", `${open}.textContent.includes("Відкрити на «Studio PC»")`);
        // The phone's panel is short and scrolls.
        await page.cdp.evaluate(
          `[...${open}.querySelectorAll("button")]
             .find((one) => one.textContent.startsWith("Відкрити на"))
             .scrollIntoView({ block: "center" })`,
        );
      };
      const id = encodeURIComponent(`${pc}:p.reference.s1`);
      await page.cdp.send("Emulation.clearDeviceMetricsOverride");
      await page.show(`/m/s/${id}`);
      await page.sees(
        "the phone's session",
        `document.querySelector(".phone .conversation-panel")?.textContent.includes("far away")`,
      );
      expect(await page.cdp.evaluate(`document.querySelector(".computers-menu")`)).toBeNull();
      await shots(page, "tools", "390", tools);

      const here = `/sessions/${id}`;
      await page.cdp.send("Emulation.clearDeviceMetricsOverride");
      await page.show(`${here}`);
      await page.sees(
        "the session here",
        `document.querySelector(".hub-sidebar .conversation-panel")?.textContent.includes("far away")`,
      );
      expect(await page.cdp.evaluate(`document.querySelector(".computers-menu")`)).toBeNull();
      await shots(page, "tools", "1200", tools);
      if (SHOTS) {
        await page.cdp.send("Emulation.clearDeviceMetricsOverride");
        await page.show(`${here}`);
      }
      await tools();
      await page.press(".conversation-nav-open button", "Відкрити на «Studio PC»");
      const other = await browser.tab();
      // A loopback hub serves its page as localhost: only the port says whose it is.
      await other.sees(
        "their pairing page",
        `location.port === "${b.core.apiPort}" && location.pathname === "/pair"`,
      );
      // Not silently: one press.
      await other.sees("the form", `document.querySelector("form button[type=submit]")`);
      expect(await other.cdp.evaluate(`window.opener === null`)).toBe(true);
      await shots(other, "pair-from-hub", "1200");
      await other.press("form button[type=submit]");
      await other.sees(
        "the same session there",
        `location.pathname === "/sessions/${encodeURIComponent("reference:s1")}"
           && document.body?.textContent.includes("far away")`,
      );
      expect(await page.cdp.evaluate(`location.pathname`)).toBe(here);
      // The device it made is there to be seen and revoked, and says whose way it came.
      const devices = (await b.client.http("GET", "/api/v1/devices")).body as {
        items: Array<{ name: string }>;
      };
      expect(devices.items.filter((one) => one.name.includes(" · "))).toHaveLength(1);
    });

    it("offers the other hub when its own core no longer answers", async () => {
      await page.show(`/`);
      await page.sees("the start page", `document.querySelector(".computers-menu")`);
      await page.cdp.send("Runtime.evaluate", {
        expression: `void window.open("${a.core.baseUrl}/m/", "_blank")`,
        userGesture: true,
      });
      phone = await browser.tab();
      await phone.sees("the phone's page", `document.querySelector(".computers-menu")`);
      await page.sees(
        "remembered",
        `localStorage.getItem("agent-hub.computers")?.includes(${JSON.stringify(b.core.baseUrl)})`,
      );
      const stopped = Date.now();
      await a.core.stop();
      await page.sees("the panel", `document.querySelector(".offline-panel a")`, 60_000);
      // Not on a short reconnect.
      expect(Date.now() - stopped).toBeGreaterThan(9000);
      expect(
        await page.cdp.evaluate(`document.querySelector(".offline-panel a").getAttribute("href")`),
      ).toBe(`${b.core.baseUrl}/`);
      await phone.sees("the phone's panel", `document.querySelector(".offline-panel a")`, 60_000);
      expect(
        await phone.cdp.evaluate(`document.querySelector(".offline-panel a").getAttribute("href")`),
      ).toBe(`${b.core.baseUrl}/m/`);
      await shots(page, "offline", "1200");
      for (const width of ["390", "320"] as const) await shots(phone, "offline", width);

      const { home, offset } = a.core;
      a.core = await startDevCore({}, { reuse: { home, offset } });
      await page.sees("gone", `!document.querySelector(".offline-panel")`, 60_000);
    });
  },
);
