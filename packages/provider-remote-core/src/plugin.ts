/**
 * The provider plugin of one machine (FB-83): a worker thread whose id is `workerData.instance`
 * and whose options are the machine record. It emits `link.changed`, dials again on
 * `reconcile {wake}`, and stores only the other core's id, the event cursor and the clock offset.
 */
import { workerData } from "node:worker_threads";
import {
  defineProvider,
  type Manifest,
  type ProviderContext,
  ProviderError,
  type ProviderModule,
} from "@agent-hub/contract/provider/v2";
import { ANSWER_THERE, CODE_OFFLINE, createAttention, type MachineAttention } from "./attention.ts";
import { type Bytes, createBytes } from "./bytes.ts";
import { offline } from "./call.ts";
import { type Control, createControl } from "./control.ts";
import {
  createForwarder,
  type Forwarder,
  type ForwardHandle,
  NOTICE_PROJECTS_SKIPPED,
  NOTICE_SKIPPED,
  REASON_OUTDATED,
} from "./forward.ts";
import { type LinkDeps, type LinkRecord, RemoteLink } from "./link.ts";
import { mirrorDescription } from "./mirrored.ts";
import { createProjects, type MachineProjectOps } from "./projects.ts";
import { createReads, type Reads } from "./reads.ts";
import { notSent } from "./send.ts";
import { createSubagents, type MachineSubagents } from "./subagents.ts";
import { createWatcher, type Watcher } from "./watch.ts";

const THERE_TEXTS: Record<(typeof ANSWER_THERE)[number], { en: string; uk: string }> = {
  phpstorm: { en: "PhpStorm on that computer", uk: "PhpStorm на тому комп'ютері" },
  terminal: { en: "the terminal on that computer", uk: "терміналі на тому комп'ютері" },
  background: {
    en: "the background agent on that computer",
    uk: "фоновому агенті на тому комп'ютері",
  },
  host: { en: "the session on that computer", uk: "сесії на тому комп'ютері" },
};

/** The cursor is written at most this often. */
const CURSOR_WRITE_MS = 10_000;

function isRecord(value: unknown): value is LinkRecord {
  const record = value as Partial<LinkRecord> | null;
  return (
    (record?.origin === null || typeof record?.origin === "string") &&
    typeof record.deviceId === "string" &&
    typeof record.coreId === "string" &&
    typeof record.privateKeyJwk === "object" &&
    record.privateKeyJwk !== null
  );
}

export interface PluginDeps extends LinkDeps {
  forward?: Forwarder;
}

export function createRemotePlugin(instance: string, deps: PluginDeps = {}): ProviderModule {
  let link: RemoteLink | null = null;
  let forwarding: ForwardHandle | null = null;
  let cursorTimer: NodeJS.Timeout | null = null;
  let reads: Reads | null = null;
  let watcher: Watcher | null = null;
  let attention: MachineAttention | null = null;
  let subagents: MachineSubagents | null = null;
  let projects: MachineProjectOps | null = null;
  let control: Control | null = null;
  let bytes: Bytes | null = null;

  /** A part that exists once the machine record came. */
  const part = <T>(value: T | null): T => {
    if (value === null) throw offline();
    return value;
  };

  /** A command before the machine record came: nothing of it left. */
  const steer = (): Control => {
    if (control === null) throw notSent();
    return control;
  };

  const manifest: Manifest = {
    id: instance,
    name: "Agent Hub",
    version: "0.1.0",
    api: 2,
    agent: { name: "agent-hub" },
    // Everything the other hub offers for its sessions (each session's `steer` says it). Its
    // files are added once it is known that it serves them (`mirrored.ts`).
    capabilities: {
      sessions: true,
      subagents: { reported: true },
      conversation: { outline: true, subagentTraces: true, live: true },
      history: true,
      launch: true,
      continue: true,
      message: true,
      interrupt: true,
      stop: true,
      takeOver: true,
      attention: { permission: true, question: true },
      commands: true,
      models: { effort: true, switchRunning: true },
      permissionMode: { switchRunning: true },
      usage: true,
      context: { categories: true },
      suggestions: true,
      activity: { toolErrors: true, background: true },
    },
    texts: {
      [REASON_OUTDATED]: {
        en: "Update the hub on that computer to control its sessions.",
        uk: "Щоб керувати сесіями, оновіть хаб на тому комп'ютері.",
      },
      [CODE_OFFLINE]: {
        en: "That computer cannot be reached.",
        uk: "Комп'ютер не в мережі.",
      },
      ...Object.fromEntries(ANSWER_THERE.map((where) => [`there.${where}`, THERE_TEXTS[where]])),
      [NOTICE_PROJECTS_SKIPPED]: {
        en: "{count} projects of this computer cannot be shown.",
        uk: "Не показано проєктів цього комп'ютера: {count}.",
      },
      [NOTICE_SKIPPED]: {
        en: "{count} sessions of this computer cannot be shown.",
        uk: "Не показано сесій цього комп'ютера: {count}.",
      },
    },
  };

  function connect(ctx: ProviderContext, record: LinkRecord, coreVersion: string, offset: number) {
    const made = new RemoteLink({
      ...deps,
      record,
      clientVersion: coreVersion,
      clockOffsetMs: offset,
      renewRoad: (via) => ctx.emit("road.refused", { via }),
    });
    let storedOffset = offset;
    // A loss is told before its facts: the core must know the computer is away when its
    // sessions fall asleep, or it would end their open requests.
    made.onStatus((status) => {
      if (status.link !== "online") ctx.emit("link.changed", status);
    });
    // The forwarder listens before the rest: the facts go out before the link is `online`, and
    // a session before what belongs to it.
    const forward = (deps.forward ?? createForwarder())(made, ctx);
    forwarding = forward;
    attention = createAttention(made, ctx, forward);
    subagents = createSubagents(made, ctx, forward);
    reads = createReads(made, ctx);
    watcher = createWatcher(made, ctx, reads);
    projects = createProjects(made, forward);
    control = createControl(made, instance, forward);
    bytes = createBytes(made);
    // Before the link is told `online` to the core, so it is offered nothing it would refuse.
    mirrorDescription(made, ctx, {
      texts: manifest.texts,
      capabilities: manifest.capabilities,
    });
    made.onStatus((status) => {
      if (status.link === "online") ctx.emit("link.changed", status);
    });
    made.onChange((change) => {
      if (change.kind === "snapshot" && made.clockOffsetMs !== storedOffset) {
        storedOffset = made.clockOffsetMs;
        ctx.emit("storage.put", { key: "clockOffsetMs", value: storedOffset });
      }
      cursorTimer ??= setTimeout(() => {
        cursorTimer = null;
        const state = made.state;
        if (state) {
          ctx.emit("storage.put", {
            key: "cursor",
            value: { epoch: state.epoch, seq: state.seq },
          });
        }
      }, CURSOR_WRITE_MS);
      cursorTimer.unref();
    });
    ctx.emit("storage.put", { key: "coreId", value: record.coreId });
    ctx.emit("link.changed", made.status);
    return made;
  }

  return defineProvider({
    manifest,
    notes: {
      welcome: (args, ctx) => {
        if (link || !isRecord(args.options)) return;
        // What was stored for another pairing under this name does not count.
        const same = args.storage.coreId === args.options.coreId;
        const offset = same ? args.storage.clockOffsetMs : 0;
        link = connect(
          ctx,
          args.options,
          args.coreVersion,
          typeof offset === "number" ? offset : 0,
        );
      },
      "roads.set": (args) => {
        link?.setRoads(args.origin, args.roads);
      },
      "sessions.seed": (args) => {
        forwarding?.seed(args.sessions.map((session) => session.sessionId));
      },
      "sessions.resend": (args) => {
        forwarding?.resend(args.sessionIds);
      },
      "session.seen": (args) => {
        forwarding?.seen(args.sessionId, args.turnEndAt);
      },
      "conversation.watch": (args) => {
        watcher?.set(args.sessionId, args.on);
      },
    },
    ops: {
      start: () => {
        if (!link) throw new ProviderError("prepare_failed", "no machine record");
        link.start();
        return {};
      },
      reconcile: () => {
        link?.wake();
        return { poll: "skipped" as const };
      },
      "conversation.page": (args) => part(reads).page(args),
      "conversation.outline": (args) => part(reads).outline(args),
      "history.list": (args) => part(reads).history(args),
      "commands.list": (args) => part(reads).commands(args),
      "models.list": (args) => part(reads).models(args),
      "launch.describe": (args) => part(control).describe(args),
      "session.message": (args) => steer().message(args),
      "session.interrupt": (args) => steer().interrupt(args),
      "session.stop": (args) => steer().stopSession(args),
      "session.setModel": (args) => steer().setModel(args),
      "session.setPermissionMode": (args) => steer().setPermissionMode(args),
      "session.launch": (args) => steer().launch(args),
      "session.continue": (args) => steer().continue(args),
      "command.outcome": (args) => part(control).outcome(args),
      "upload.remove": (args) => part(control).removeUpload(args),
      "usage.refresh": () => part(reads).usage(),
      "bytes.open": (args) => part(bytes).open(args),
      "artifacts.list": (args) => part(reads).artifacts(args),
      "session.contextDetail": (args) => part(reads).context(args),
      "attention.detail": (args) => part(attention).detail(args),
      "attention.answer": (args) => part(attention).answer(args),
      "folders.list": (args) => part(projects).list(args),
      "project.register": (args) => part(projects).register(args),
      "rights.request": (args) => part(projects).requestRights(args),
      "pairing.create": () => part(projects).pairingCode(),
      "subagent.ask": (args) => part(subagents).ask(args),
      "subagent.falseAlarm": (args) => part(subagents).falseAlarm(args),
      stop: () => {
        if (cursorTimer) clearTimeout(cursorTimer);
        cursorTimer = null;
        watcher?.stop();
        bytes?.stop();
        control?.stop();
        attention?.stop();
        subagents?.stop();
        reads?.stop();
        forwarding?.stop();
        link?.stop();
        return {};
      },
    },
  });
}

const instance = (workerData as { instance?: unknown } | null)?.instance;

/** Listed in `providers` by hand there is no instance, and the plugin does not connect. */
const plugin: ProviderModule =
  typeof instance === "string"
    ? createRemotePlugin(instance)
    : {
        api: 2,
        connect() {
          throw new Error("the remote-core plugin runs once per machine");
        },
      };

export default plugin;
