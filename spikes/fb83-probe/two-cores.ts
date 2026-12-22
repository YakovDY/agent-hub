/**
 * FB-83/FB-99: two temporary hubs on this Mac pair through a real `tailscale serve` address.
 * B turns its own address on (`remote.enable`), A pairs by that address, both sides compare the
 * code, the link goes online, B turns the address off again. Prints the steps; never touches the
 * hub on 47800. Run: node --conditions=development spikes/fb83-probe/two-cores.ts
 */
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startDevCore } from "../../e2e/src/support/dev-core.ts";
import { HubClient } from "../../e2e/src/support/hub-client.ts";

const claudeBin = join(mkdtempSync(join(tmpdir(), "ah-bin-")), "claude");
writeFileSync(claudeBin, "#!/bin/sh\necho '[]'\n");
chmodSync(claudeBin, 0o755);
const t0 = Date.now();
const say = (what: string, value: unknown = "") =>
  console.log(`${String(Date.now() - t0).padStart(6)} ms  ${what}`, JSON.stringify(value));
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

const cores = await Promise.all([startDevCore({ claudeBin }), startDevCore({ claudeBin })]);
const [a, b] = await Promise.all(cores.map((core) => HubClient.pair(core.baseUrl, core.adminSock)));
if (!a || !b) throw new Error("no clients");
let enabled = false;
try {
  say("cores", cores.map((core) => core.baseUrl));
  say("B remote before", (await b.http("GET", "/api/v1/remote")).body);
  const on = await b.command("remote.enable", {});
  say("B remote.enable", [on.status, on.body]);
  enabled = on.status === 200;
  const { origin } = (await b.http("GET", "/api/v1/remote")).body as { origin: string | null };
  if (!enabled || !origin) throw new Error("no address");
  const asked = await a.command("machines.pair", { origin, label: "Temp" });
  say("A machines.pair", [asked.status, asked.body]);
  const { items } = (await b.http("GET", "/api/v1/pair/requests")).body as {
    items: Array<{ requestId: string; code: string; name: string }>;
  };
  say("B sees", items);
  const answered = await b.command("devices.answerPairRequest", {
    requestId: items[0]?.requestId,
    accept: true,
  });
  say("B accepts", answered.status);
  const machine = async () =>
    ((await a.http("GET", "/api/v1/machines")).body as { items: Array<{ id: string; link: string }> })
      .items[0];
  const wait = async (link: string, ms: number) => {
    const until = Date.now() + ms;
    while ((await machine())?.link !== link && Date.now() < until) await sleep(100);
    say(`A link (waiting for ${link})`, (await machine())?.link);
  };
  await wait("online", 20_000);
  say("A discover", (await a.http("GET", "/api/v1/machines/discover")).body);
  const off = await b.command("remote.disable", {});
  say("B remote.disable", [off.status, off.body]);
  enabled = off.status !== 200;
  await wait("offline", 60_000);
  const again = await b.command("remote.enable", {});
  enabled = again.status === 200;
  say("B remote.enable again", [again.status, again.body]);
  await a.command("machines.reconnect", { id: (await machine())?.id });
  await wait("online", 60_000);
  const removed = await a.command("machines.remove", { id: (await machine())?.id });
  say("A machines.remove", removed.status);
  say(
    "B devices",
    ((await b.http("GET", "/api/v1/devices")).body as { items?: unknown[] }).items ?? "?",
  );
} finally {
  if (enabled) say("B remote.disable", (await b.command("remote.disable", {})).status);
  await Promise.all(cores.map((core) => core.stop()));
}
