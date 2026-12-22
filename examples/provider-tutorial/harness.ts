/**
 * A stand-in for the hub in unit tests (docs/plugins, chapter 11). It loads a plugin, sends it
 * notes and operations, and checks everything it says with the same schemas the hub uses.
 */
import {
  type CoreToPlugin,
  type EventData,
  type EventName,
  EventSchemas,
  HelloMessage,
  type Manifest,
  type OpArgs,
  type OpName,
  OpSchemas,
  type OpValue,
  type PluginToCore,
  type ProviderModule,
} from "@agent-hub/contract/provider/v2";

export interface Harness {
  manifest: Manifest;
  welcome(root: string, options?: Record<string, unknown>): void;
  note(op: string, args: Record<string, unknown>): void;
  /** The value of an operation; throws the plugin's error code when it refuses. */
  call<O extends OpName>(op: O, args: OpArgs<O>): Promise<OpValue<O>>;
  events<E extends EventName>(name: E): EventData<E>[];
  until(what: string, ready: () => boolean): Promise<void>;
}

export function connect(plugin: ProviderModule): Harness {
  const sent: PluginToCore[] = [];
  let toPlugin: (message: CoreToPlugin) => void = () => {};
  let nextId = 1;

  plugin.connect({
    send: (message) => {
      // The hub drops a wrong event and writes one log line. A test must be louder.
      if (message.t === "event") {
        const schema = EventSchemas[message.ev as EventName];
        if (!schema) throw new Error(`unknown event ${message.ev}`);
        schema.parse(message.data);
      }
      // A worker's messages are copied, so anything that is not JSON would be lost.
      sent.push(JSON.parse(JSON.stringify(message)) as PluginToCore);
    },
    onMessage: (handler) => {
      toPlugin = handler;
    },
  });
  const { manifest } = HelloMessage.parse(sent[0]);

  const until = async (what: string, ready: () => boolean): Promise<void> => {
    const deadline = Date.now() + 5000;
    while (!ready()) {
      if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };

  const note = (op: string, args: Record<string, unknown>) => toPlugin({ t: "note", op, args });

  return {
    manifest,
    note,
    until,
    welcome: (root, options = {}) =>
      note("welcome", {
        api: 2,
        coreVersion: "0.0.0",
        locale: "en",
        projects: [{ projectId: "prj_1", root, ignoredFolders: [], active: true }],
        options,
        storage: {},
      }),
    async call(op, args) {
      const id = nextId++;
      toPlugin({
        t: "op",
        id,
        op,
        args: OpSchemas[op].args.parse(args) as Record<string, unknown>,
      });
      const result = () => sent.find((message) => message.t === "result" && message.id === id);
      await until(op, () => result() !== undefined);
      const answer = result();
      if (answer?.t !== "result") throw new Error("no result");
      if (!answer.ok) throw new Error(answer.code);
      return OpSchemas[op].value.parse(answer.value) as OpValue<typeof op>;
    },
    events: <E extends EventName>(name: E) =>
      sent.flatMap((message) =>
        message.t === "event" && message.ev === name ? [message.data as EventData<E>] : [],
      ),
  };
}
