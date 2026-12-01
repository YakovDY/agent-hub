/** `launchctl` calls and the post-bootstrap `/api/meta` wait (AD-28). */
import { execFile } from "node:child_process";
import type { Meta } from "@agent-hub/contract";
import { type InstallContext, LAUNCHD_LABEL } from "./context.ts";
import { fetchMeta } from "./preflight.ts";

export interface LaunchctlResult {
  ok: boolean;
  /** Exit code, or the spawn error code. */
  code: string;
  stderr: string;
}

export function launchctl(ctx: InstallContext, args: readonly string[]): Promise<LaunchctlResult> {
  return new Promise((done) => {
    execFile(ctx.launchctl, [...args], { timeout: 30_000 }, (error, _stdout, stderr) => {
      if (!error) {
        done({ ok: true, code: "0", stderr: String(stderr) });
        return;
      }
      done({ ok: false, code: String(error.code ?? "error"), stderr: String(stderr).trim() });
    });
  });
}

export const serviceTarget = (ctx: InstallContext) => `gui/${ctx.uid}/${LAUNCHD_LABEL}`;
export const domainTarget = (ctx: InstallContext) => `gui/${ctx.uid}`;

/** `launchctl bootout gui/<uid>/local.agent-hub.core`; errors (not loaded) are ignored. */
export async function bootout(ctx: InstallContext): Promise<void> {
  await launchctl(ctx, ["bootout", serviceTarget(ctx)]);
}

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/**
 * `launchctl bootstrap gui/<uid> <plist>`. A service still going down after `bootout` can make
 * it fail once, so it is tried up to 3 times, 1 s apart.
 */
export async function bootstrap(ctx: InstallContext, plist: string): Promise<LaunchctlResult> {
  let result = await launchctl(ctx, ["bootstrap", domainTarget(ctx), plist]);
  for (let attempt = 2; attempt <= 3 && !result.ok; attempt += 1) {
    await sleep(1000);
    result = await launchctl(ctx, ["bootstrap", domainTarget(ctx), plist]);
  }
  return result;
}

/** Polls `GET /api/meta` until a valid `Meta` answers or `timeoutMs` passes. */
export async function waitForMeta(apiPort: number, timeoutMs: number): Promise<Meta | null> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const left = deadline - Date.now();
    if (left <= 0) return null;
    const meta = await fetchMeta(apiPort, Math.min(1000, left));
    if (meta) return meta;
    await sleep(Math.min(200, Math.max(0, deadline - Date.now())));
  }
}
