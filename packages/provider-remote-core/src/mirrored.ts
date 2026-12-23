/**
 * What of the other hub changes this plugin's own description (FB-83 R5). Its plugins' texts
 * (option, trust and reason labels) are known only once linked, and are sent with
 * `texts.changed`. A hub too old to be controlled has its controls taken off, and the files of
 * one that serves them are added (FB-83 R6, `capabilities.changed`), so nothing offers what
 * would only be refused.
 */
import {
  CORE_BYTES_FEATURE,
  type ProviderCapabilities,
  type TextCatalogue,
} from "@agent-hub/contract";
import type { ProviderContext } from "@agent-hub/contract/provider/v2";
import { AGENT_LABEL, agentLabel } from "./control.ts";
import { controllable } from "./forward.ts";
import type { RemoteLink } from "./link.ts";

/** The catalogue's limit, and a size well within one event's. */
const MAX_TEXTS = 500;
const MAX_BYTES = 200 * 1024;
const TEXT_MAX = 160;

/** The own texts first, then those of the other hub's agents, Claude's before the rest. */
function textsThere(link: RemoteLink, own: TextCatalogue): TextCatalogue {
  const providers = [...(link.state?.providers.values() ?? [])].sort(
    (a, b) => Number(b.id === "claude") - Number(a.id === "claude"),
  );
  const out: TextCatalogue = { ...own };
  let count = Object.keys(out).length;
  let bytes = Buffer.byteLength(JSON.stringify(out));
  const add = (code: string, text: TextCatalogue[string]) => {
    if (count >= MAX_TEXTS || Object.hasOwn(out, code)) return;
    bytes += Buffer.byteLength(JSON.stringify({ [code]: text }));
    if (bytes > MAX_BYTES) return;
    out[code] = text;
    count += 1;
  };
  add(AGENT_LABEL, { en: "Agent", uk: "Агент" });
  for (const provider of providers) {
    add(agentLabel(provider.id), { en: provider.name.slice(0, TEXT_MAX) });
  }
  for (const provider of providers) {
    for (const [code, text] of Object.entries(provider.texts)) add(code, text);
  }
  return out;
}

/** What can be asked of the other hub as it is now. */
function capabilitiesThere(link: RemoteLink, own: ProviderCapabilities): ProviderCapabilities {
  const steered = controllable(link)
    ? own
    : {
        ...own,
        message: false,
        interrupt: false,
        stop: false,
        continue: false,
        takeOver: false,
        models: { effort: true },
        // FB-110: the chip stays, read-only.
        permissionMode: {},
      };
  if (!link.features.includes(CORE_BYTES_FEATURE)) return steered;
  const uploads = controllable(link) ? uploadsThere(link) : undefined;
  return { ...steered, artifacts: true, ...(uploads ? { uploads } : {}) };
}

/** What every agent there that takes messages takes; undefined when there is no such kind. */
function uploadsThere(link: RemoteLink): ProviderCapabilities["uploads"] {
  const agents = [...(link.state?.providers.values() ?? [])].filter(
    // Depth one: an agent the other hub itself got from a third one is not passed on.
    (info) => info.machine === undefined && info.capabilities.message === true,
  );
  const all = (kind: "images" | "files") =>
    agents.length > 0 && agents.every((info) => info.capabilities.uploads?.[kind] === true);
  const images = all("images");
  const files = all("files");
  return images || files ? { images, files } : undefined;
}

export function mirrorDescription(
  link: RemoteLink,
  ctx: ProviderContext,
  own: { texts: TextCatalogue; capabilities: ProviderCapabilities },
): void {
  let texts = JSON.stringify(own.texts);
  let capabilities = JSON.stringify(own.capabilities);
  const sendTexts = () => {
    if (!link.state) return;
    const next = textsThere(link, own.texts);
    const json = JSON.stringify(next);
    if (json === texts) return;
    texts = json;
    ctx.emit("texts.changed", { texts: next });
  };
  const sendCapabilities = () => {
    const next = capabilitiesThere(link, own.capabilities);
    const json = JSON.stringify(next);
    if (json === capabilities) return;
    capabilities = json;
    ctx.emit("capabilities.changed", { capabilities: next });
  };
  link.onChange((change) => {
    if (change.kind !== "snapshot" && change.type !== "provider.updated") return;
    sendTexts();
    if (link.status.link === "online") sendCapabilities();
  });
  link.onStatus((status) => {
    if (status.link === "online") sendCapabilities();
  });
}
