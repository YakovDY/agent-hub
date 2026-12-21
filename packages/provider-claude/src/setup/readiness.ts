/**
 * What `agent-hub setup` asks about Claude Code first (FB-98 D3): the program is there (the
 * finder `install` uses), and it is signed in (the no-turn check of FB-95: no model call, about
 * 0.1 s; 3 s at most). Signed out is a warning, never a stop; a failed or slow check says nothing.
 */
import { existsSync } from "node:fs";
import {
  SetupCannotRunError,
  type SetupContext,
  type SetupReadiness,
} from "@agent-hub/contract/provider/setup";
import { ListingSessions } from "../commands/listing.ts";
import { type CheckSignedOut, createSdkSignedOutCheck } from "../usage/source.ts";
import { resolveClaudeBin } from "./inputs.ts";

const CHECK_MS = 3_000;
const INSTALL_DOCS = "https://code.claude.com/docs/en/setup";

const notFound = (where: string): SetupReadiness => ({
  found: [],
  warnings: [],
  stops: [
    `Claude Code was not found${where}. Install it (${INSTALL_DOCS}), then run this same command again.`,
  ],
});

export async function claudeReadiness(ctx: SetupContext): Promise<SetupReadiness> {
  let bin: string | null;
  try {
    bin = resolveClaudeBin(ctx);
  } catch (error) {
    if (error instanceof SetupCannotRunError) return notFound(` (${error.message})`);
    throw error;
  }
  if (bin === null) return notFound("");
  if (!existsSync(bin)) return notFound(` at ${bin} (claudeBin in config.json)`);
  const found = [`Claude Code found: ${bin}`];
  // Tests inject the check (`setupInputs.claude.signedOutCheck`).
  const injected = ctx.inputs.signedOutCheck;
  const check: CheckSignedOut =
    typeof injected === "function"
      ? (injected as CheckSignedOut)
      : createSdkSignedOutCheck({
          claudeBin: bin,
          cwd: ctx.userHome,
          listing: new ListingSessions(),
          env: ctx.env,
          timeoutMs: CHECK_MS,
        });
  let signedOut: boolean | null = null;
  let timer: NodeJS.Timeout | undefined;
  try {
    signedOut = await Promise.race([
      check().catch(() => null),
      new Promise<null>((done) => {
        timer = setTimeout(() => done(null), CHECK_MS);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
  return {
    found,
    warnings:
      signedOut === true
        ? [
            "Claude Code is not signed in. Open a terminal, run `claude` and sign in; the hub starts anyway and shows the same note until you do.",
          ]
        : [],
    stops: [],
  };
}
