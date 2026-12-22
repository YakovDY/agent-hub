/**
 * FB-99: hubs in the user's tailnet. Only while the dialog asks: `tailscale status --json`
 * (read-only), then `GET /api/meta` on ports 47843 to 47846 of the computers of the same
 * Tailscale user that are online and not phones, and of this computer itself (another core on
 * it, as with WSL). Nothing is stored and nothing leaves the tailnet.
 */
import type { CoreOs, DiscoveredHub, MachineDiscovery } from "@agent-hub/contract";
import type { TailscaleExec } from "../remote-check.ts";
import { HubClient, type HubMeta } from "./machines-client.ts";

export const DISCOVERY_PORTS = [47843, 47844, 47845, 47846] as const;
export const DISCOVERY_TIMEOUT_MS = 2500;
const AT_ONCE = 8;
/** At most this many computers are asked; the dialog waits for the slowest. */
const MAX_COMPUTERS = 50;
const PHONES = new Set(["android", "ios", "tvos"]);

export interface Computer {
  name: string;
  dnsName: string;
  os: string;
}

type Node = Record<string, unknown> | undefined;

function computerOf(node: Node): Computer | null {
  const dnsName = typeof node?.DNSName === "string" ? node.DNSName.replace(/\.$/, "") : "";
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(dnsName)) return null;
  return {
    name: dnsName.split(".")[0] ?? dnsName,
    dnsName: dnsName.toLowerCase(),
    os: typeof node?.OS === "string" ? node.OS.slice(0, 32) : "",
  };
}

/** The computers to ask, from `tailscale status --json`; or why none can be. */
export function computersOf(status: unknown): Computer[] | { problem: string } {
  const data = status as { BackendState?: unknown; Self?: Node; Peer?: Record<string, Node> };
  if (typeof data !== "object" || data === null) return { problem: "unreadable" };
  if (data.BackendState !== "Running") return { problem: "not_running" };
  const user = data.Self?.UserID;
  const self = computerOf(data.Self);
  const peers = Object.values(data.Peer ?? {}).filter(
    (peer) =>
      peer?.UserID === user &&
      user !== undefined &&
      peer?.Online === true &&
      !PHONES.has(String(peer?.OS).toLowerCase()),
  );
  return [
    ...(self ? [self] : []),
    ...peers.map(computerOf).filter((computer): computer is Computer => computer !== null),
  ].slice(0, MAX_COMPUTERS);
}

export interface DiscoveryOptions {
  /** Null when no Tailscale CLI was found. */
  exec: TailscaleExec | null;
  client: HubClient;
  /** Our own boot epoch: the address that answers with it is this hub. */
  epoch: string;
  knownOrigins: ReadonlySet<string>;
  clientVersion: string;
  newer: (a: string, b: string) => boolean;
  ports?: readonly number[];
}

const nothing = (problem: string): MachineDiscovery => ({ hubs: [], silent: [], problem });

export async function discover(options: DiscoveryOptions): Promise<MachineDiscovery> {
  if (!options.exec) return nothing("cli_missing");
  const out = await options.exec(["status", "--json"]);
  let status: unknown;
  try {
    status = JSON.parse(out.stdout);
  } catch {
    return nothing(out.code === 0 ? "unreadable" : "not_running");
  }
  const computers = computersOf(status);
  if (!Array.isArray(computers)) return nothing(computers.problem);

  const questions = computers.flatMap((computer) =>
    (options.ports ?? DISCOVERY_PORTS).map((port) => ({
      computer,
      origin: `https://${computer.dnsName}:${port}`,
    })),
  );
  const answers: Array<{ meta: HubMeta | null }> = questions.map(() => ({ meta: null }));
  let next = 0;
  const worker = async () => {
    for (let at = next++; at < questions.length; at = next++) {
      const question = questions[at];
      const answer = answers[at];
      if (!question || !answer) continue;
      answer.meta = await options.client
        .meta(question.origin, DISCOVERY_TIMEOUT_MS)
        .catch(() => null);
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, worker));

  const hubs: DiscoveredHub[] = [];
  const answered = new Set<Computer>();
  for (const [at, { computer, origin }] of questions.entries()) {
    const meta = answers[at]?.meta;
    if (!meta) continue;
    answered.add(computer);
    if (meta.epoch === options.epoch) continue;
    const os: CoreOs | null = meta.os;
    hubs.push({
      origin,
      name: computer.name,
      os,
      version: meta.coreVersion,
      state:
        meta.apiVersion > 1 || options.newer(meta.minClientVersion, options.clientVersion)
          ? "main_outdated"
          : HubClient.linkable(meta)
            ? "ready"
            : "outdated",
      known: options.knownOrigins.has(origin),
    });
  }
  // This computer is not "silent": it is where the question comes from.
  const self = computerOf((status as { Self?: Node }).Self)?.dnsName;
  return {
    hubs,
    silent: computers
      .filter((computer) => !answered.has(computer) && computer.dnsName !== self)
      .map((computer) => ({ name: computer.name, os: computer.os })),
    problem: null,
  };
}
