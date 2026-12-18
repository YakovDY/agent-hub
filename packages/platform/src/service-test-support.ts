import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ServiceDeps, ServiceSpec, ToolResult, ToolRunner } from "./service.ts";

/** Not a `.test.ts` file, but only tests import it (the boundary test reads every `src` file). */
export type Script = (file: string, args: readonly string[]) => Partial<ToolResult> | undefined;

export function recorder(script: Script = () => undefined): {
  calls: string[];
  run: ToolRunner;
} {
  const calls: string[] = [];
  return {
    calls,
    run: async (file, args) => {
      calls.push([file, ...args].join(" "));
      return { ok: true, code: "0", stdout: "", stderr: "", ...script(file, args) };
    },
  };
}

export const failure = (code = "1", stderr = "boom"): Partial<ToolResult> => ({
  ok: false,
  code,
  stderr,
});

export function tempDir(): string {
  return realpathSync(mkdtempSync(join(tmpdir(), "svc-")));
}

export function specOf(dir: string, extra: Partial<ServiceSpec> = {}): ServiceSpec {
  return {
    nodePath: "/opt/node/bin/node",
    coreMain: "/opt/hub/packages/core/dist/main.js",
    stateDir: join(dir, ".agent-hub"),
    pathBin: null,
    portOffset: 0,
    outLog: join(dir, ".agent-hub", "logs", "service.out.log"),
    errLog: join(dir, ".agent-hub", "logs", "service.err.log"),
    ...extra,
  };
}

export function depsOf(dir: string, extra: Partial<ServiceDeps> = {}): ServiceDeps {
  return {
    homeDir: dir,
    stateDir: join(dir, ".agent-hub"),
    env: { USER: "u", HOME: dir },
    sleep: async () => undefined,
    ...extra,
  };
}
