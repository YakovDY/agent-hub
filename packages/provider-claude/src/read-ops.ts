/**
 * FB-49 P5: the Claude plugin's read operations (AD-99): `commands.list` and `models.list`
 * (the per-cwd caches live in `commands/`). The handlers are plain functions over a `ReadSide`
 * the wiring builds in `prepare`, so a test (or the core's test harness) can call them without a
 * channel. Results are content-bearing and never logged here (AD-18).
 */
import type { OpArgs, OpValue } from "@agent-hub/contract/provider/v2";
import { ProviderError } from "@agent-hub/contract/provider/v2";
import type { ProjectModelsService } from "./commands/models.ts";
import type { SessionCommandsService } from "./commands/service.ts";

/** What the read ops need; built by `createClaudePhases` once `prepare` has run. */
export interface ReadSide {
  commands: Pick<SessionCommandsService, "get" | "getByCwd">;
  models: Pick<ProjectModelsService, "get">;
}

/** The handlers keyed by op name, ready for `defineProvider({ ops })`. */
export interface ReadOps {
  "commands.list": (args: OpArgs<"commands.list">) => Promise<OpValue<"commands.list">>;
  "models.list": (args: OpArgs<"models.list">) => Promise<OpValue<"models.list">>;
}

/** `side` is resolved per call: it is null until `prepare` has built the parts. */
export function createReadOps(side: () => ReadSide | null): ReadOps {
  const ready = (): ReadSide => {
    const value = side();
    if (value === null) throw new ProviderError("internal", "not prepared");
    return value;
  };
  return {
    "commands.list": async (args) => {
      const { commands } = ready();
      if ("sessionId" in args) {
        const found = await commands.get(args.sessionId);
        if (found === null) throw new ProviderError("session_not_found");
        return found;
      }
      return commands.getByCwd(args.projectRoot);
    },
    "models.list": async (args) => ready().models.get(args.projectRoot),
  };
}
