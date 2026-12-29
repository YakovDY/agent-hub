/**
 * FB-127: in a real browser, every control and every menu, list and popover it opens stays wholly
 * inside the window. Headless Chrome opens each page of the web client in several window sizes on
 * a temporary core with invented agents, presses every control that opens something (where it
 * stands, and scrolled to the bottom and the top edge) and measures what came. No real `claude`.
 * Needs `npm run build` first.
 *
 *   npm run controls:check [-- --shots <dir>]
 *
 * Exit: 0 passed, 1 something is cut off, 77 skipped (no Chrome; set `AGENT_HUB_CHROME`).
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AdminPairingCode } from "@agent-hub/contract";
import { Cdp } from "./memory/cdp.ts";
import { startDevCore } from "./support/dev-core.ts";
import { startFakeAgent, until } from "./support/fake-agent.ts";
import { adminRequest, HubClient } from "./support/hub-client.ts";
import { e2eDir } from "./support/paths.ts";

const CHROME = [
  process.env.AGENT_HUB_CHROME,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
].find((path) => path !== undefined && existsSync(path));
const at = process.argv.indexOf("--shots");
const shots = at < 0 ? undefined : process.argv[at + 1];

const DESKTOP = [
  [1280, 800],
  [980, 560],
  [760, 420],
] as const;
const PHONE = [
  [390, 844],
  [320, 480],
] as const;

/** Runs in the page: measures; answers with one line per control or panel that is cut off. */
const PAGE = `window.__view = (() => {
  const seen = (e) => e.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  const name = (e) => (e.getAttribute("aria-label") || e.innerText || e.className || e.tagName)
    .toString().trim().replace(/\\s+/g, " ").slice(0, 50);
  const out = (r, box) => r.left < box.left - 1 || r.top < box.top - 1 ||
    r.right > box.right + 1 || r.bottom > box.bottom + 1;
  const win = () => ({ left: 0, top: 0, right: innerWidth, bottom: innerHeight });
  const at = (r) => [r.left, r.top, r.right, r.bottom].map(Math.round).join(",");
  const OPENS = '[aria-haspopup]:not([role=combobox]), .dropbutton-caret, summary';
  const PANELS = '[role=menu], [role=listbox], .picker-popover, .picker-sheet, dialog[open]';
  return {
    count: () => [...document.querySelectorAll(OPENS)].filter((e) => seen(e) && !e.disabled).length,
    async open(n, edge) {
      const e = [...document.querySelectorAll(OPENS)].filter((x) => seen(x) && !x.disabled)[n];
      if (!e) return null;
      if (edge) e.scrollIntoView({ block: edge });
      e.focus();
      // A menu closes when the page scrolls: let the scroll end first.
      await new Promise((done) => setTimeout(done, 50));
      e.click();
      return name(e);
    },
    panels() {
      const bad = [];
      const all = [...document.querySelectorAll(PANELS)].filter(seen);
      for (const p of all) {
        const r = p.getBoundingClientRect();
        if (out(r, win())) bad.push("outside the window: " + p.className + " " + at(r));
        for (const [x, y] of [[r.left + 8, r.top + 8], [r.right - 8, r.top + 8],
          [r.left + 8, r.bottom - 8], [r.right - 8, r.bottom - 8]]) {
          const hit = document.elementFromPoint(x, y);
          if (!hit || !(p.contains(hit) || hit.contains(p))) {
            bad.push("covered or cut: " + p.className + " at " + Math.round(x) + "," + Math.round(y));
            break;
          }
        }
        // What does not fit must be reachable by scrolling, in the panel or around it.
        for (let e = p; e && e !== document.body; e = e.parentElement) {
          const o = getComputedStyle(e);
          if (e.scrollHeight > e.clientHeight + 2 && o.overflowY === "hidden")
            bad.push("cannot be scrolled: " + e.className);
          if (o.position === "fixed") break;
        }
        for (const item of p.querySelectorAll("button, a, [role=option]")) {
          item.scrollIntoView({ block: "nearest" });
          if (seen(item) && out(item.getBoundingClientRect(), r)) bad.push("item cut: " + name(item));
        }
      }
      return { n: all.length, bad };
    },
    controls() {
      const bad = [];
      for (const e of document.querySelectorAll("button, a, input, textarea, select, summary")) {
        if (!seen(e) || e.closest(".visually-hidden")) continue;
        const r = e.getBoundingClientRect();
        if (r.width < 2 || r.height < 2) continue;
        if (r.left < -1 || r.right > innerWidth + 1) bad.push("wider than the window: " + name(e) + " " + at(r));
        for (let p = e.parentElement; p; p = p.parentElement) {
          const o = getComputedStyle(p);
          if (o.position === "fixed" && out(p.getBoundingClientRect(), win())) {
            bad.push("fixed outside: " + p.className);
          }
          if (o.overflowX === "visible") continue;
          const b = p.getBoundingClientRect();
          if ((o.overflowX === "hidden" || o.overflowX === "clip") && (r.left < b.left - 1 || r.right > b.right + 1)) {
            bad.push("cut by " + p.className + ": " + name(e));
          }
          break;
        }
      }
      if (document.documentElement.scrollWidth > innerWidth + 1) bad.push("the page scrolls sideways");
      return [...new Set(bad)];
    },
    tips() {
      const bad = [];
      for (const e of document.querySelectorAll(".has-tip")) {
        if (!seen(e)) continue;
        const show = document.createElement("style");
        show.textContent = ".has-tip::after { display: block !important }";
        document.head.append(show);
        const s = getComputedStyle(e, "::after");
        const px = (v) => Number.parseFloat(v) || 0;
        const r = e.getBoundingClientRect();
        const w = px(s.width), h = px(s.height);
        const left = e.classList.contains("tip-start") ? r.left : r.right - w;
        const box = { left, right: left + w, bottom: r.top - 6, top: r.top - 6 - h };
        show.remove();
        if (out(box, win())) bad.push("tip outside the window: " + name(e) + " " + at(box));
      }
      return bad;
    },
  };
})();`;

async function main(chrome: string): Promise<number> {
  const agent = await startFakeAgent();
  const core = await startDevCore(agent.config);
  const profile = mkdtempSync(join(tmpdir(), "ah-view-chrome-"));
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
      "about:blank",
    ],
    { stdio: "ignore" },
  );
  const failures = new Set<string>();
  const byPage = new Map<string, number>();
  let opened = 0;
  try {
    if (shots) mkdirSync(shots, { recursive: true });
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
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: PAGE });
    const js = <T>(expression: string) => cdp.evaluate<T>(expression);
    const sees = (what: string, expression: string) =>
      until(what, () => js<boolean>(`Boolean(${expression})`));
    const rest = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    const key = async (name: string) => {
      for (const type of ["keyDown", "keyUp"]) {
        await cdp.send("Input.dispatchKeyEvent", {
          type,
          key: name,
          code: name,
          windowsVirtualKeyCode: 27,
        });
      }
    };
    let picture = 0;
    const shoot = async (label: string) => {
      if (!shots) return;
      const { data } = (await cdp.send("Page.captureScreenshot", { format: "png" })) as {
        data: string;
      };
      picture += 1;
      const file = `${String(picture).padStart(3, "0")}-${label.replace(/[^\p{L}\d]+/gu, "-")}.png`;
      writeFileSync(join(shots, file), Buffer.from(data, "base64"));
    };

    const admin = await HubClient.pair(core.baseUrl, core.adminSock);
    const roots = ["garden-shop", "recipe-box"].map((name) => e2eDir(`controls-in-view/${name}`));
    for (const path of roots) await admin.command("projects.register", { path });
    for (let n = 0; n < 8; n += 1) {
      const status = n % 2 === 0 ? "idle" : "busy";
      await agent.emit({
        ev: "session",
        id: `s${n}`,
        cwd: roots[n % 2],
        title: `An invented agent with a rather long title, number ${n}`,
        status,
      });
    }
    await agent.line("s0", "assistant", "An invented answer.");
    await agent.emit({
      ev: "ask",
      key: "k1",
      id: "s1",
      type: "permission",
      tool: "shell",
      rules: Array.from({ length: 8 }, (_, n) => ({
        id: `r${n}`,
        label: `Always allow an invented command with a long name ${n}`,
        scope: "session",
        subject: `node scripts/import-number-${n}.js --with-a-long-option`,
      })),
      input: `node scripts/import.js ${"--file data/track.gpx ".repeat(20)}`,
    });
    await agent.emit({
      ev: "ask",
      key: "k2",
      id: "s3",
      type: "question",
      tool: "ask",
      questions: Array.from({ length: 3 }, (_, q) => ({
        text: `Invented question ${q}: which of these ways should the agent take?`,
        header: `Question ${q}`,
        multi: q === 1,
        options: Array.from({ length: 4 }, (_, n) => ({
          label: `Way ${n} with a rather long name`,
          note: "A long explanation of what this choice means. ".repeat(4),
        })),
      })),
    });
    const snap = await until("the invented agents", async () => {
      const now = await admin.snapshot();
      return now.sessions.length === 8 ? now : null;
    });
    const project = encodeURIComponent(snap.projects[0]?.projectId ?? "");
    const idOf = (n: number) =>
      encodeURIComponent(
        snap.sessions.find((one) => one.title?.endsWith(`number ${n}`))?.sessionId ?? "",
      );
    const session = idOf(0);
    const asking = idOf(3);
    // FB-128: messages sent from the hub carry a read mark.
    for (const text of ["An invented request.", "And one more."]) {
      await admin.command("sessions.sendMessage", {
        sessionId: decodeURIComponent(session),
        text,
      });
    }

    const asked = async (kind: string) => {
      const one = await until(`the ${kind}`, async () =>
        (await admin.snapshot()).attention?.find((row) => row.kind === kind),
      );
      return encodeURIComponent(one.id);
    };
    const request = await asked("permission");
    const question = await asked("question");

    const code = AdminPairingCode.parse(
      (await adminRequest(core.adminSock, "POST", "/admin/v1/pairing-codes")).body,
    ).code;
    await cdp.send("Page.navigate", { url: `${core.baseUrl}/pair#code=${code}` });
    await sees("the pairing form", `document.querySelector("form button[type=submit]:enabled")`);
    await js(`document.querySelector("form button[type=submit]").click()`);
    await sees("signed in", `location.pathname === "/" && document.querySelector(".home-top")`);

    const pages: Array<readonly [path: string, sizes: ReadonlyArray<readonly [number, number]>]> = [
      ["/", DESKTOP],
      [`/projects/${project}/launch`, DESKTOP],
      [`/projects/${project}/history`, DESKTOP],
      [`/sessions/${session}`, DESKTOP],
      [`/sessions/${asking}`, DESKTOP],
      ["/attention", DESKTOP],
      [`/attention/${request}`, DESKTOP],
      [`/attention/${question}`, DESKTOP],
      ["/settings", DESKTOP],
      ["/metrics", DESKTOP],
      ["/m/attention", PHONE],
      ["/m/sessions", PHONE],
      [`/m/launch/${project}`, PHONE],
      [`/m/history/${project}`, PHONE],
      [`/m/s/${session}`, PHONE],
      [`/m/s/${asking}`, PHONE],
      [`/m/a/${request}`, PHONE],
      [`/m/a/${question}`, PHONE],
      ["/m/settings", PHONE],
    ];
    for (const [path, sizes] of pages) {
      const short = path.replace(/prj_\w+|att_\w+|reference(:|%3A)\w+/, "…");
      for (const [width, height] of sizes) {
        const where = `${short} ${width}x${height}`;
        const counted = (shown: number) => {
          opened += shown;
          byPage.set(short, (byPage.get(short) ?? 0) + shown);
        };
        const note = (what: string, lines: readonly string[]) => {
          for (const line of lines) failures.add(`${where} · ${what}: ${line}`);
        };
        await cdp.send("Emulation.setDeviceMetricsOverride", {
          width,
          height,
          deviceScaleFactor: 1,
          mobile: path.startsWith("/m/"),
        });
        // Inside the page: a reload signs in again, and the hub limits how often.
        const open = async () => {
          const phone = path.startsWith("/m/");
          if ((await js<boolean>(`location.pathname.startsWith("/m/")`)) !== phone) {
            await cdp.send("Page.navigate", { url: `${core.baseUrl}${path}` });
          } else {
            await js(`(() => { document.activeElement?.blur(); history.pushState(null, "", "/pair");
              dispatchEvent(new PopStateEvent("popstate")); })()`);
            await rest(50);
            await js(`(() => { history.pushState(null, "", ${JSON.stringify(path)});
              dispatchEvent(new PopStateEvent("popstate")); })()`);
          }
          await sees(
            `${where} is ready`,
            `document.readyState === "complete" && window.__view && location.pathname === ${JSON.stringify(path)} &&
              document.querySelector(${JSON.stringify(phone ? ".phone-head" : ".hub-handle, .home-top, main h1, main h2")})`,
          );
          await rest(350);
        };
        await open();
        note("page", await js<string[]>("__view.controls()"));
        note("tips", await js<string[]>("__view.tips()"));
        await shoot(where);
        // A question opens its dialog by itself.
        const first = await js<{ n: number; bad: string[] }>("__view.panels()");
        counted(first.n);
        note("open at once", first.bad);
        // Nothing under a modal dialog can be pressed: close it first, as a person would.
        if (first.n > 0) await key("Escape");
        const count = Math.min(await js<number>("__view.count()"), 12);
        for (let n = 0; n < count; n += 1) {
          for (const edge of ["", "end", "start"]) {
            const control = await js<string | null>(`__view.open(${n}, ${JSON.stringify(edge)})`);
            if (control === null) continue;
            await rest(60);
            const { n: shown, bad } = await js<{ n: number; bad: string[] }>("__view.panels()");
            counted(shown);
            note(`${control} (${edge || "in place"})`, bad);
            if (bad.length > 0 || (shown > 0 && edge === "end")) await shoot(`${where} ${control}`);
            await key("Escape");
            // A <details> has no Esc: press it again.
            await js(`(() => { const e = document.activeElement;
              if (e?.tagName === "SUMMARY" && e.parentElement.open) e.click(); })()`);
            if (await js<boolean>(`__view.panels().n > 0`)) await open();
          }
        }
        // The command list under a "/" (its own pages only).
        if (await js<boolean>(`Boolean(document.querySelector("textarea[role=combobox]"))`)) {
          for (const edge of ["center", "end", "start"]) {
            await js(`(() => { const a = document.querySelector("textarea[role=combobox]");
              a.scrollIntoView({ block: "${edge}" }); a.focus(); a.select(); })()`);
            await cdp.send("Input.insertText", { text: "/" });
            await rest(200);
            const { n: shown, bad } = await js<{ n: number; bad: string[] }>("__view.panels()");
            counted(shown);
            note(`"/" (${edge})`, bad);
            if (shown > 0) await shoot(`${where} slash ${edge}`);
            else failures.add(`${where} · "/" (${edge}): no list opened`);
            // Emptied, not Esc: a list closed with Esc stays closed for the same "/".
            await js(`document.querySelector("textarea[role=combobox]").select()`);
            await js(`document.execCommand("delete")`);
          }
        }
        // The words of the icons (FB-128, FB-129), under the pointer.
        const icons = await js<number>(`document.querySelectorAll(".icon-tip").length`);
        for (let n = 0; n < icons; n += 1) {
          const at = await js<{ x: number; y: number } | null>(
            `(() => { const e = document.querySelectorAll(".icon-tip")[${n}];
              e?.scrollIntoView({ block: "nearest" }); const r = e?.getBoundingClientRect();
              return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null; })()`,
          );
          if (at === null) continue;
          await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...at });
          await rest(200);
          const tip = await js<string | null>(`(() => {
            const t = document.querySelector(".icon-tip-bubble");
            if (!t) return "no words";
            const r = t.getBoundingClientRect();
            return r.left < 0 || r.top < 0 || r.right > innerWidth || r.bottom > innerHeight
              ? "outside the window: " + t.innerText : null; })()`);
          counted(1);
          if (tip !== null) note(`icon ${n}`, [tip]);
          if (n === icons - 1) await shoot(`${where} icon words`);
          await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 0, y: 0 });
        }
        // FB-131: a refused message makes a notice above the composer.
        if (path.endsWith(`/${session}`)) {
          await js(`(() => { window.__fetch ??= window.fetch;
            window.fetch = (input, init) => String(input).endsWith("sessions.sendMessage")
              ? Promise.reject(new TypeError("offline")) : window.__fetch(input, init);
            const a = document.querySelector(".composer textarea"); a?.focus(); })()`);
          await cdp.send("Input.insertText", { text: "Unsent" });
          await js(`document.querySelector(".composer-send")?.click()`);
          await rest(500);
          if (!(await js<boolean>(`Boolean(document.querySelector(".notice"))`))) {
            failures.add(`${where}: no notice after a refused message`);
          }
          note("notice", await js<string[]>("__view.controls()"));
          // The chat is drawn again and again while an agent works: still one line, and it closes.
          for (let n = 0; n < 4; n += 1) {
            await agent.emit({
              ev: "session",
              id: "s0",
              cwd: roots[0],
              title: `An invented agent with a rather long title, number 0`,
              status: n % 2 === 0 ? "busy" : "idle",
            });
            await rest(120);
          }
          const lines = await js<number>(`document.querySelectorAll(".notice").length`);
          if (lines !== 1) failures.add(`${where}: ${lines} notices instead of one`);
          await shoot(`${where} notice`);
          await js(`(() => { document.querySelector(".notice-close")?.click();
            window.fetch = window.__fetch; })()`);
          await rest(400);
          if (await js<boolean>(`Boolean(document.querySelector(".notice"))`)) {
            failures.add(`${where}: the notice does not close`);
          }
          await js(`(() => { const a = document.querySelector(".composer textarea");
            a?.focus(); a?.select(); document.execCommand("delete"); })()`);
        }
        // Dialogs, by the words on their buttons.
        for (const words of path === "/settings" ? ["Додати комп", "Вибрати теку"] : []) {
          const pressed = await js<boolean>(`(() => {
            const b = [...document.querySelectorAll("button")]
              .find((x) => x.innerText.includes(${JSON.stringify(words)}) && x.checkVisibility());
            b?.scrollIntoView({ block: "end" }); b?.click(); return Boolean(b); })()`);
          if (!pressed) failures.add(`${where}: no button "${words}"`);
          await rest(400);
          const { n: shown, bad } = await js<{ n: number; bad: string[] }>("__view.panels()");
          counted(shown);
          note(words, [...bad, ...(await js<string[]>("__view.controls()"))]);
          await shoot(`${where} ${words}`);
          await open();
        }
        // The meadow's own menu, at its corners.
        if (path === "/") {
          const box = await js<{ l: number; t: number; r: number; b: number } | null>(
            `(() => { const c = document.querySelector(".meadow canvas")?.getBoundingClientRect();
              return c ? { l: c.left, t: c.top, r: c.right, b: Math.min(c.bottom, innerHeight) } : null; })()`,
          );
          for (const [x, y] of box
            ? [
                [box.r - 4, box.b - 4],
                [box.l + 4, box.t + 4],
              ]
            : []) {
            for (const type of ["mousePressed", "mouseReleased"]) {
              const press = { type, x, y, button: "right", clickCount: 1 };
              await cdp.send("Input.dispatchMouseEvent", press);
            }
            await rest(80);
            const { n: shown, bad } = await js<{ n: number; bad: string[] }>("__view.panels()");
            counted(shown);
            note("the meadow's menu", bad);
            await key("Escape");
          }
        }
      }
    }
    // FB-132: the request a session was started with is the first message of its chat.
    await cdp.send("Page.navigate", { url: `${core.baseUrl}/projects/${project}/launch` });
    await sees("the launch form", `document.querySelector(".launch-card textarea")`);
    await js(`document.querySelector(".launch-card textarea").focus()`);
    await cdp.send("Input.insertText", { text: "An invented first request" });
    await sees(
      "the launch",
      `(() => { const b = document.querySelector(".launch-card button[type=submit]:enabled"); b?.click(); return b; })()`,
    );
    await sees("the new chat", `location.pathname.startsWith("/sessions/")`);
    await rest(2000);
    const start = await js<string>(
      `document.querySelector(".conversation li[data-item-id]")?.innerText ?? "an empty chat"`,
    );
    if (!start.includes("An invented first request")) failures.add(`a new session shows ${start}`);
    await shoot("a new session");
    cdp.close();
  } finally {
    const gone = new Promise((resolve) => child.once("exit", resolve));
    child.kill("SIGTERM");
    await gone;
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    await core.dispose();
    agent.stop();
  }
  for (const line of failures) console.log(`CUT  ${line}`);
  console.log([...byPage].map(([page, n]) => `${page}: ${n}`).join("\n"));
  console.log(`${opened} panels opened, ${failures.size} problems`);
  return failures.size > 0 || opened === 0 ? 1 : 0;
}

if (CHROME === undefined) {
  console.log("skipped: no Chrome found (set AGENT_HUB_CHROME)");
  process.exitCode = 77;
} else process.exitCode = await main(CHROME);
