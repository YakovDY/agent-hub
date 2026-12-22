/**
 * FB-83: the hub's pages of two temporary cores in a real headless browser, no fake API. Pairs
 * from the pages, reads a conversation of the other hub and answers its request, stops it and
 * starts it again; a picture per step. The agent on B is the reference plugin's fake agent.
 *
 * Run (after `npm run build`): CHROME=<headless shell> OUT=<folder> \
 *   node --conditions=development spikes/fb83-probe/browser-look.ts
 */
import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startDevCore } from "../../e2e/src/support/dev-core.ts";
import { HubClient } from "../../e2e/src/support/hub-client.ts";
import { e2eDir, REPO_ROOT } from "../../e2e/src/support/paths.ts";

const OUT = process.env.OUT ?? mkdtempSync(join(tmpdir(), "look-"));
mkdirSync(OUT, { recursive: true });
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const t0 = Date.now();
const say = (what: string) => console.log(`${String(Date.now() - t0).padStart(6)} ms  ${what}`);

// --- a small CDP client -----------------------------------------------------------------------
const chrome = spawn(
  process.env.CHROME ?? "",
  ["--remote-debugging-port=0", `--user-data-dir=${mkdtempSync(join(tmpdir(), "cdp-"))}`, "about:blank"],
  { stdio: ["ignore", "ignore", "pipe"] },
);
const wsUrl = await new Promise<string>((done) => {
  let text = "";
  chrome.stderr.on("data", (chunk) => {
    text += String(chunk);
    const found = /DevTools listening on (ws:\S+)/.exec(text);
    if (found?.[1]) done(found[1]);
  });
});
const socket = new WebSocket(wsUrl);
await new Promise((done) => socket.addEventListener("open", done));
let next = 0;
const waiting = new Map<number, (value: any) => void>();
const errors: string[] = [];
socket.addEventListener("message", (event) => {
  const message = JSON.parse(String(event.data));
  if (message.id) waiting.get(message.id)?.(message);
  else if (message.method === "Runtime.exceptionThrown")
    errors.push(message.params.exceptionDetails?.exception?.description ?? "exception");
  else if (message.method === "Log.entryAdded" && message.params.entry.level === "error")
    errors.push(`${message.params.entry.text} ${message.params.entry.url ?? ""}`);
});
const cdp = (method: string, params: object = {}, sessionId?: string): Promise<any> =>
  new Promise((done, fail) => {
    next += 1;
    waiting.set(next, (m) => (m.error ? fail(new Error(`${method}: ${m.error.message}`)) : done(m.result)));
    socket.send(JSON.stringify({ id: next, method, params, sessionId }));
  });

class Page {
  sid = "";
  static async open(url: string, width: number, height: number, mobile = false): Promise<Page> {
    const page = new Page();
    const { browserContextId } = await cdp("Target.createBrowserContext");
    const { targetId } = await cdp("Target.createTarget", { url: "about:blank", browserContextId });
    page.sid = (await cdp("Target.attachToTarget", { targetId, flatten: true })).sessionId;
    for (const domain of ["Page", "Runtime", "Log"]) await cdp(`${domain}.enable`, {}, page.sid);
    await cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile }, page.sid);
    await cdp("Page.navigate", { url }, page.sid);
    return page;
  }
  async js<T>(expression: string): Promise<T> {
    const { result, exceptionDetails } = await cdp(
      "Runtime.evaluate",
      { expression, awaitPromise: true, returnByValue: true, userGesture: true },
      this.sid,
    );
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description);
    return result.value as T;
  }
  text = () => this.js<string>("document.body.innerText");
  async until(what: string, ms = 20_000): Promise<void> {
    const end = Date.now() + ms;
    while (!(await this.text()).includes(what)) {
      if (Date.now() > end) {
        await this.shot("failed");
        throw new Error(`no "${what}" in: ${(await this.text()).slice(0, 1500)}`);
      }
      await sleep(100);
    }
  }
  /** Clicks the last visible control whose text or label contains `label`. */
  async click(label: string): Promise<void> {
    const ok = await this.js<boolean>(`(() => {
      const all = [...document.querySelectorAll('button,a,[role=button],[role=menuitem],[role=option],summary,label,input[type=radio]')]
        .filter((e) => e.getClientRects().length && !e.disabled
          && ((e.innerText || '') + ' ' + (e.getAttribute('aria-label') || '')).includes(${JSON.stringify(label)}));
      const exact = all.filter((e) => (e.innerText || '').trim().startsWith(${JSON.stringify(label)}));
      (exact.at(-1) ?? all.at(-1))?.click();
      return all.length > 0;
    })()`);
    if (!ok) {
      await this.shot("failed");
      throw new Error(`nothing to click: ${label}`);
    }
  }
  async type(selector: string, value: string): Promise<void> {
    await this.js(`document.querySelector(${JSON.stringify(selector)}).focus()`);
    await cdp("Input.insertText", { text: value }, this.sid);
  }
  async shot(name: string): Promise<void> {
    const { data } = await cdp("Page.captureScreenshot", { format: "png" }, this.sid);
    writeFileSync(join(OUT, `${name}.png`), Buffer.from(data, "base64"));
    say(`picture ${name}`);
  }
}

// --- two hubs ---------------------------------------------------------------------------------
const dir = mkdtempSync(join(tmpdir(), "ah-look-"));
const claudeBin = join(dir, "claude");
writeFileSync(claudeBin, "#!/bin/sh\necho '[]'\n");
chmodSync(claudeBin, 0o755);
const agentSocket = join(dir, "a.sock");
const REF = join(REPO_ROOT, "examples", "provider-reference");
const agent = spawn(process.execPath, [join(REF, "fake-agent.ts"), "--socket", agentSocket, "--exit-with-parent"], {
  stdio: ["pipe", "pipe", "inherit"],
});
await new Promise<void>((done) => agent.stdout.once("data", () => done()));
async function script(body: object): Promise<void> {
  const to = createConnection(agentSocket);
  await new Promise((done) => to.once("connect", done));
  const answer = new Promise((done) => to.once("data", done));
  to.write(`${JSON.stringify({ rid: 1, ...body })}\n`);
  await answer;
  to.destroy();
}
const line = (role: string, text: string, extra: object = {}) =>
  script({ cmd: "script.line", session: "s1", role, text, ...extra });

let [a, b] = await Promise.all([
  startDevCore({ claudeBin }),
  startDevCore({
    configVersion: 2,
    providers: [join(REF, "plugin.ts")],
    providerOptions: { reference: { agentSocket }, claude: { claudeBin } },
  }),
]);
try {
  const [apiA, apiB] = await Promise.all([a, b].map((core) => HubClient.pair(core.baseUrl, core.adminSock)));
  if (!apiA || !apiB) throw new Error("no clients");
  await apiA.command("projects.register", { path: e2eDir("look-local") });
  await apiB.command("projects.register", { path: e2eDir("look-shop") });
  await script({ cmd: "script.emit", event: { ev: "session", id: "s1", cwd: e2eDir("look-shop"), status: "idle", title: "Fix the checkout totals" } });
  await line("user", "Why is the total wrong with a discount?");
  await line("assistant", "The discount is applied **twice**: once in the cart and once at checkout.");

  const link = async (api: HubClient, core: { baseUrl: string }, phone = false) => {
    const answer = await api.command("devices.createPairingCode", { formFactor: phone ? "phone" : "desktop" });
    const { code } = (answer.body as { result?: { code?: string } }).result ?? {};
    if (!code) throw new Error(`no pairing code: ${JSON.stringify(answer.body)}`);
    return `${core.baseUrl}${phone ? "/m" : ""}/pair#code=${code}`;
  };
  const signIn = async (page: Page) => {
    await sleep(1500);
    if (/Спарити|Під’єднати/.test(await page.text())) {
      await page.js(`[...document.querySelectorAll('button')].find((b) => b.type === 'submit')?.click()`);
    }
  };
  const pageA = await Page.open(await link(apiA, a), 1440, 900);
  await signIn(pageA);
  const pageB = await Page.open(await link(apiB, b), 1440, 900);
  await signIn(pageB);
  await pageA.until("look-local");
  await pageB.until("look-shop");

  await pageA.click("Налаштування");
  await pageA.until("Комп’ютери");
  await pageA.click("Додати комп’ютер");
  await pageA.until("Або вставте посилання");
  await sleep(3000);
  await pageA.shot("01-a-add");
  await pageA.type("dialog input, [role=dialog] input", b.baseUrl);
  await pageA.click("Додати");
  await pageB.until("Під’єднати комп’ютер?");
  await sleep(1200);
  await pageA.shot("02-a-code");
  await pageB.shot("03-b-confirm");
  await pageB.click("Дозволити");
  const paired = Date.now();
  await pageA.until("у мережі");
  say(`online on the page ${Date.now() - paired} ms after the press`);
  await sleep(800);
  await pageA.shot("04-a-computers");
  await pageB.click("Налаштування");
  await pageB.until("Доступ з інших");
  await pageB.shot("05-b-settings");
  await pageA.click("Закрити");
  await pageA.shot("05-a-card");
  await pageA.click("Назад");
  await pageA.until("Fix the checkout totals");
  await pageA.click("Fix the checkout totals");
  await pageA.until("twice");
  await pageA.shot("06-a-chat");
  await line("assistant", "I will remove the second one.");
  await pageA.until("I will remove the second one.", 10_000);
  await script({ cmd: "script.emit", event: { ev: "ask", key: "k1", rev: "1", id: "s1", kind: "permission", tool: "Bash", input: "npm run check-totals" } });
  await pageA.until("npm run check-totals", 15_000);
  await sleep(500);
  await pageA.shot("07-a-request");
  const phone = await Page.open(await link(apiA, a, true), 390, 844, true);
  await signIn(phone);
  await sleep(2500);
  await phone.shot("08-phone");
  await b.kill();
  await pageA.until("не в мережі", 60_000);
  await sleep(500);
  await pageA.shot("09-a-offline");
  await phone.shot("10-phone-offline");
  b = await startDevCore({}, { reuse: { home: b.home, offset: b.offset } });
  const back = Date.now();
  while ((await pageA.text()).includes("не в мережі") && Date.now() - back < 60_000) await sleep(200);
  say(`back after ${Date.now() - back} ms`);
  await pageA.until("npm run check-totals");
  await pageA.click("Дозволити");
  await sleep(2500);
  await pageA.shot("11-a-answered");
} catch (error) {
  console.log(String((error as Error).stack).slice(0, 2500));
} finally {
  console.log("page errors:", [...new Set(errors)].slice(0, 20));
  await Promise.all([a.dispose(), b.dispose()]);
  agent.kill();
  chrome.kill();
  socket.close();
}
console.log(OUT);
