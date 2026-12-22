/**
 * FB-106: the example interface in a real browser. Builds the start kit, lets a temporary core
 * serve its `site/` at `/own/` with the real CSP, and works it by clicks in headless Chrome:
 * pairing, an approval, a message, a lost answer, the core going away, and the way back to the
 * standard interface. Then the same example on the hub of `agent-hub interface try`, worked by its
 * triggers. No real `claude`. Needs `npm run build` first.
 *
 *   npm run interface:smoke [-- --shots <dir>]   pictures of the page: light, dark, 390 px
 *
 * Exit: 0 passed, 1 failed, 77 skipped (no Chrome; set `AGENT_HUB_CHROME`).
 */
import { execFileSync, spawn } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AdminPairingCode } from "@agent-hub/contract";
import { Cdp } from "./memory/cdp.ts";
import { type DevCore, startDevCore } from "./support/dev-core.ts";
import { startFakeAgent, until } from "./support/fake-agent.ts";
import { adminRequest, HubClient } from "./support/hub-client.ts";
import { e2eDir, REPO_ROOT } from "./support/paths.ts";

const CHROMES = [
  process.env.AGENT_HUB_CHROME,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
];
const shots = process.argv.includes("--shots")
  ? process.argv[process.argv.indexOf("--shots") + 1]
  : undefined;

/** Kept by the page itself, from before its first script: what the CSP or a bug broke. */
const WATCH = `window.__errors = [];
addEventListener("securitypolicyviolation", (e) => __errors.push("CSP " + e.violatedDirective));
addEventListener("error", (e) => __errors.push(String(e.message)));
addEventListener("unhandledrejection", (e) => __errors.push(String(e.reason)));`;

async function openChrome(chrome: string) {
  const profile = mkdtempSync(join(tmpdir(), "ah-ui-chrome-"));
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
      "--hide-scrollbars",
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
  const page = await until("Chrome's page", async () => {
    const list = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as Array<{
      type: string;
      webSocketDebuggerUrl: string;
    }>;
    return list.find((target) => target.type === "page");
  });
  const cdp = await Cdp.connect(page.webSocketDebuggerUrl);
  await cdp.send("Page.enable");
  await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: WATCH });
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

async function main(chrome: string): Promise<void> {
  const work = mkdtempSync(join(tmpdir(), "ah-ui-kit-"));
  const kit = join(work, "kit");
  execFileSync(process.execPath, [
    join(REPO_ROOT, "packages", "client", "scripts", "build-kit.ts"),
    "--out",
    kit,
  ]);
  const site = join(kit, "site");
  const agent = await startFakeAgent();
  let core: DevCore = await startDevCore({ ...agent.config, interfaceDir: site });
  const { home, offset } = core;
  const browser = await openChrome(chrome);
  const { cdp } = browser;

  const js = <T>(expression: string) => cdp.evaluate<T>(expression);
  const sees = (what: string, expression: string, ms?: number) =>
    until(what, () => js<boolean>(`Boolean(${expression})`), ms);
  const text = (selector: string) =>
    `(document.querySelector(${JSON.stringify(selector)})?.innerText ?? "")`;
  const says = (selector: string, words: string, ms?: number) =>
    sees(`"${words}" in ${selector}`, `${text(selector)}.includes(${JSON.stringify(words)})`, ms);
  const visible = (selector: string) =>
    `document.querySelector(${JSON.stringify(selector)})?.checkVisibility()`;
  /** Presses the button (or link) with this text, once it can be pressed. */
  const press = (words: string, within = "body") =>
    sees(
      `pressed ${words}`,
      `(() => {
        const found = [...document.querySelectorAll(${JSON.stringify(`${within} button, ${within} a`)})]
          .find((b) => b.innerText.includes(${JSON.stringify(words)}) && !b.disabled && b.checkVisibility());
        found?.click();
        return found;
      })()`,
    );
  const type = (selector: string, value: string) =>
    js(`(() => {
      const field = document.querySelector(${JSON.stringify(selector)});
      field.value = ${JSON.stringify(value)};
      field.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
  const go = async (path: string) => {
    await cdp.send("Page.navigate", { url: `${core.baseUrl}${path}` });
    await sees("the page", `location.href !== "about:blank" && document.readyState === "complete"`);
  };
  const noErrors = async (where: string) => {
    const errors = await js<string[]>("window.__errors");
    if (errors.length > 0) throw new Error(`${where}: ${errors.join("; ")}`);
  };
  const view = async (width: number, height: number, dark: boolean) => {
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 2,
      mobile: width < 600,
    });
    await cdp.send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-color-scheme", value: dark ? "dark" : "light" }],
    });
  };
  /** A picture in light, dark and on a phone; no page may be wider than the phone. */
  const picture = async (name: string) => {
    for (const [suffix, width, height, dark] of [
      ["light", 1280, 800, false],
      ["dark", 1280, 800, true],
      ["phone", 390, 844, false],
      ["phone-dark", 390, 844, true],
    ] as const) {
      await view(width, height, dark);
      const wide = await js<number>("document.documentElement.scrollWidth");
      if (wide > width) throw new Error(`${name}: ${wide} px wide at ${width} px`);
      if (!shots) continue;
      const { data } = (await cdp.send("Page.captureScreenshot", { format: "png" })) as {
        data: string;
      };
      writeFileSync(join(shots, `${name}-${suffix}.png`), Buffer.from(data, "base64"));
    }
    await view(1280, 800, false);
  };
  const restart = async (config: Record<string, unknown>) => {
    await core.stop();
    writeFileSync(join(home, "config.json"), JSON.stringify(config));
    core = await startDevCore({}, { reuse: { home, offset } });
  };
  const pairingCode = async () =>
    AdminPairingCode.parse(
      (await adminRequest(core.adminSock, "POST", "/admin/v1/pairing-codes")).body,
    ).code;
  /** The code block of the kit's guide that holds `words`. */
  const guide = (words: string) => {
    const blocks = readFileSync(join(kit, "README.md"), "utf8").matchAll(
      /^```\w+\n([\s\S]*?)^```$/gm,
    );
    const found = [...blocks].map((match) => match[1] ?? "").find((code) => code.includes(words));
    if (!found) throw new Error(`the guide has no code with ${words}`);
    return found;
  };
  const step = (name: string) => console.log(`ok  ${name}`);

  try {
    if (shots) mkdirSync(shots, { recursive: true });
    await view(1280, 800, false);
    // The dev core's own config keeps what `startDevCore` added to it.
    const config = JSON.parse(readFileSync(join(home, "config.json"), "utf8"));

    await go("/");
    await sees("/ leads to /own/", `location.pathname === "/own/"`);
    await sees("pairing", visible("#pair"));
    await picture("1-pair");
    await type("#pair-form input", "WRONG-CODE");
    await press("Pair", "#pair-form");
    await says("#pair-error", "Not paired");
    // The same page, opened with a link that holds the code: it pairs by itself.
    await js(`location.hash = "code=${await pairingCode()}"`);
    await sees("no code in the address", `!location.href.includes("code=")`);
    await says("#connection", "live");
    await says("#empty", "No projects yet");
    await picture("2-empty");
    step("pairing, a wrong code, an empty hub");

    const admin = await HubClient.pair(core.baseUrl, core.adminSock);
    const roots = ["garden-shop", "recipe-box"].map((name) => e2eDir(`interface-smoke/${name}`));
    for (const path of roots) await admin.command("projects.register", { path });
    const [shop, recipes] = roots;
    const sessions = [
      { id: "cart", cwd: shop, title: "Fix the cart total", status: "idle" },
      { id: "mail", cwd: shop, title: "Order e-mails in two languages", status: "busy" },
      { id: "search", cwd: recipes, title: "Search by ingredient", status: "busy" },
      {
        id: "photos",
        cwd: recipes,
        title: "Smaller photos <img src=x onerror=alert(1)>",
        status: "idle",
      },
    ];
    for (const one of sessions) await agent.emit({ ev: "session", ...one });
    await agent.emit({ ev: "tool", id: "mail", kind: "run", tool: "shell" });
    await agent.line("cart", "user", "The total in the cart ignores the discount.");
    await agent.line(
      "cart",
      "assistant",
      "I found it: the discount is applied after rounding.\nShall I run the tests?",
    );
    await agent.line("cart", "tool", "cart.test.js", {
      tool: { name: "read_file", failed: false },
    });
    await agent.emit({
      ev: "ask",
      key: "k1",
      id: "cart",
      type: "permission",
      tool: "shell",
      input: "npm test -- cart",
    });
    await says("#waiting", "npm test -- cart");
    await says("#working", "Order e-mails");
    // Text of an agent is text, never markup.
    await sees("no markup", `!document.querySelector("main img")`);
    await js(`document.querySelector("#resting-box").open = true`);
    await picture("3-board");
    step("the live board");

    await press("Allow", "#waiting");
    await until("allow reaches the agent", async () => (await agent.inbox("answer")).length === 1);
    await sees("the card is gone", `!document.querySelector("#waiting .request")`);
    step("an approval");

    await agent.emit({
      ev: "ask",
      key: "k2",
      id: "cart",
      type: "permission",
      tool: "write_file",
      input: "src/cart.js\n+ total = round(sum - discount)",
    });
    await agent.emit({ ev: "session", id: "cart", status: "idle" });
    await press("Fix the cart total", "#waiting");
    await says("#items", "discount is applied after rounding");
    await says("#session-requests", "write_file");
    await picture("4-agent");
    await press("Deny", "#session-requests");
    await until("deny reaches the agent", async () => (await agent.inbox("answer")).length === 2);
    await type("#text", "Yes, run them.");
    await press("Send", "#composer");
    await says("#composer-note", "Sent.");
    await says("#items", "Yes, run them.");
    step("the conversation and a message");

    // A finished turn is marked as read by the page that shows it, for every device.
    await agent.emit({ ev: "session", id: "search", status: "idle" });
    await says("#waiting", "finished, not read");
    await press("Search by ingredient", "#waiting");
    await until("read in the hub", async () => {
      const { sessions: all } = await admin.snapshot();
      return all.find((s) => s.title === "Search by ingredient")?.unseenTurnEndAt === null;
    });
    await press("Fix the cart total");
    await says("#items", "discount is applied after rounding");
    step("a finished turn is marked as read");

    // The message reaches the hub, but every answer is lost, and the hub cannot be asked either.
    await agent.emit({ ev: "session", id: "cart", status: "idle" });
    // The library calls the page's `fetch` on every request, so this is what it gets now.
    await js(`(() => {
      const real = fetch.bind(window);
      window.__real = window.fetch;
      window.fetch = async (url, init) => {
        const answer = await real(url, init);
        if (/sendMessage|command-outcomes/.test(String(url))) throw new TypeError("lost");
        return answer;
      };
    })()`);
    await type("#text", "And update the changelog.");
    await press("Send", "#composer");
    await says("#composer-note", "may have arrived");
    await sees("no second send", `document.querySelector("#send").disabled`);
    await picture("5-unsettled");
    await js("window.fetch = window.__real");
    await press("Ask the hub again");
    await says("#composer-note", "Sent.");
    const sent = (await agent.inbox("message")).filter(
      (m) => m.text === "And update the changelog.",
    );
    if (sent.length !== 1) throw new Error(`the message went out ${sent.length} times`);
    step("a lost answer: asked, not sent again");

    await noErrors("the board");
    await core.stop();
    await sees(
      "the lost connection",
      `document.querySelector("#connection").dataset.live === "false"`,
    );
    await sees("the data stays", `${text("#board")}.includes("Search by ingredient")`);
    await picture("6-offline");
    core = await startDevCore({}, { reuse: { home, offset } });
    await says("#connection", "live", 45_000);
    step("offline and back");

    // The code of the guide, exactly as it is printed there.
    writeFileSync(join(site, "first.html"), guide("<!doctype html>"));
    writeFileSync(join(site, "first.js"), guide("replaceChildren"));
    await agent.emit({ ev: "session", id: "cart", status: "idle" });
    await go("/own/first.html");
    await says("#status", "4 agents (live)");
    await says("#agents", "garden-shop: Fix the cart total, idle");
    await noErrors("the guide's first page");
    writeFileSync(join(kit, "device.js"), guide("export function fileStore"));
    writeFileSync(join(kit, "watch.js"), guide("process.argv"));
    for (const args of [[await pairingCode()], []]) {
      const watch = spawn(process.execPath, ["watch.js", ...args], {
        cwd: kit,
        env: { ...process.env, HUB_URL: core.baseUrl },
        stdio: ["ignore", "pipe", "inherit"],
      });
      try {
        let printed = "";
        watch.stdout.on("data", (chunk) => {
          printed += String(chunk);
        });
        await until("the program without a browser", () =>
          printed.includes("Fix the cart total: idle"),
        );
      } finally {
        watch.kill();
      }
    }
    step("the guide's first page, and its program without a browser");

    // A changed file shows with a reload, although the standard interface has a service worker.
    await go("/?ui=standard");
    await sees(
      "the standard interface",
      `location.pathname === "/" && !document.querySelector("#lanes")`,
    );
    await sees("its service worker", "navigator.serviceWorker.controller", 30_000);
    await go("/?ui=own");
    await sees("own again", `location.pathname === "/own/" && document.querySelector("#lanes")`);
    appendFileSync(join(site, "app.js"), "\nwindow.__changed = true;\n");
    await go("/own/");
    await sees("the changed file", "window.__changed");
    await noErrors("after the service worker");
    step("the standard interface and back; a changed file shows");

    renameSync(join(site, "index.html"), join(site, "index.off"));
    await go("/own/");
    await says("body", "cannot be shown");
    renameSync(join(site, "index.off"), join(site, "index.html"));
    const { interfaceDir: _gone, ...without } = config;
    await restart(without);
    await go("/");
    await sees("reset", `location.pathname !== "/own/"`);
    step("a broken folder, and reset");

    // `agent-hub interface try`: the example on its throwaway hub, driven by the triggers.
    const stand = spawn(
      process.execPath,
      [join(REPO_ROOT, "packages", "cli", "dist", "main.js"), "interface", "try", site],
      { env: { ...process.env, HOME: work, AGENT_HUB_HOME: join(work, "no-hub") } },
    );
    const gone = new Promise((resolve) => stand.once("exit", resolve));
    try {
      let printed = "";
      stand.stdout.on("data", (chunk) => {
        printed += String(chunk);
      });
      const control = await until("interface try", () =>
        printed.includes("Ctrl+C")
          ? printed.match(/http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]+/)?.[0]
          : undefined,
      );
      const call = async (name: string, headers: Record<string, string> = {}) => {
        const answer = await fetch(`${control}/${name}`, { headers });
        return { status: answer.status, text: await answer.text() };
      };
      const own = printed.match(/http:\/\/localhost:\d+\/own\/#code=\S+/)?.[0];
      if (!own) throw new Error("interface try printed no pairing link");
      await cdp.send("Page.navigate", { url: own });
      await says("#connection", "live");
      await says("#waiting", "npm test -- cart");
      await call("question");
      await says("#waiting", "Asks a question");
      await call("finish");
      await says("#waiting", "finished, not read");
      await call("alert");
      await says("#waiting", "the last turn failed");
      await press("Allow", "#waiting");
      await until("the answer in the log", async () =>
        (await call("log")).text.includes('"behavior":"allow"'),
      );
      const foreign = await call("code", { origin: "http://evil.example" });
      if (foreign.status !== 403) throw new Error("the control address answered a web page");
      await press("Fix the cart total");
      await says("#items", "discount is applied");
      await call("lost");
      await type("#text", "Run them again.");
      await press("Send", "#composer");
      await says("#composer-note", "may have arrived");
      await call("lost/off");
      await press("Ask the hub again");
      await says("#composer-note", "Sent.");
      await call("restart");
      await says("#connection", "live", 45_000);
      // The one refused WebSocket of a restart is the browser's own log, not an error of the page.
      await noErrors("interface try");
      step("interface try: its triggers, a lost answer, a restart");
    } finally {
      stand.kill("SIGINT");
      await gone;
    }
  } finally {
    await browser.close();
    await core.dispose();
    agent.stop();
    rmSync(work, { recursive: true, force: true });
    rmSync(join(REPO_ROOT, "sandbox", "e2e", "interface-smoke"), { recursive: true, force: true });
  }
}

const chrome = CHROMES.find((path) => path && existsSync(path));
if (chrome) {
  await main(chrome);
} else {
  console.log("interface:smoke skipped: no Chrome or Chromium (set AGENT_HUB_CHROME)");
  process.exitCode = 77;
}
