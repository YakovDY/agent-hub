/**
 * FB-105, CLI half: the registry this home names for the package a release leaves out, and the
 * line that says what is being fetched and under whose terms.
 */
import { npmRegistry, SDK_TERMS_URL } from "@agent-hub/platform/npm-package";
import type { UpdateFetchOptions } from "@agent-hub/platform/update-fetch";
import type { Io } from "../io.ts";
import type { InstallContext, InstallPaths } from "./context.ts";
import { readRawConfig } from "./providers.ts";

/** The fetch options of this home: the tests' injected parts and `updates.npmRegistry`. */
export function sdkFetchOptions(ctx: InstallContext, paths: InstallPaths): UpdateFetchOptions {
  const updates = readRawConfig(paths).updates as { npmRegistry?: unknown } | undefined;
  return {
    ...ctx.updateParts?.fetch,
    npmRegistry: npmRegistry(updates?.npmRegistry, ctx.env),
  };
}

export function fetchLine(io: Io): NonNullable<UpdateFetchOptions["onNpmFetch"]> {
  return ({ name, version, from }) =>
    io.out(
      `Getting ${name} ${version} from ${from}. It is Anthropic's software, under Anthropic's terms: ${SDK_TERMS_URL}\n`,
    );
}
