import {
  type AdminCensus,
  type AdminPairingCode,
  AdminPairingRequest,
  type AdminProviders,
  type AdminShutdown,
  type AdminStatus,
  CORE_BYTES_FEATURE,
  CORE_CONTROL_FEATURE,
  CORE_PROJECTS_FEATURE,
  ErrorCodes,
  type Machine,
  type Meta,
  type RemoteHealth,
} from "@agent-hub/contract";
import Fastify, { type FastifyInstance } from "fastify";
import { z } from "zod";
import type { Logger } from "../log.ts";
import type { Db } from "../store/db.ts";
import { countRows } from "../store/devices.ts";
import { countFailingSince, countPush } from "../store/push.ts";
import type { AuthState } from "./auth/state.ts";
import { ApiError, installErrorHandling } from "./errors.ts";

export interface AdminContext {
  meta: () => Meta;
  log: Logger;
  db: Db;
  auth: AuthState;
  apiPort: () => number;
  hookPort: () => number;
  /** Whether the API also listens on `[::1]`. */
  apiIpv6?: () => "on" | "taken" | "unavailable";
  pid: number;
  startedAt: string;
  /** `AGENT_HUB_DEV=1`: debug routes exist only then (AD-29). */
  dev?: boolean;
  /** `POST /admin/v1/debug/clock-jump`: fakes a wall-clock jump of `ms` for wake detection. */
  onClockJump?: (ms: number) => void;
  /** `POST /admin/v1/debug/lose-answers` of a throwaway hub; the route is 404 without it. */
  loseAnswers?: (seconds: number) => void;
  /** `GET /admin/v1/census` for doctor (AD-35); the route is 404 without it. Names only. */
  census?: () => Promise<AdminCensus>;
  /** `health.push` (E06 story 3): the clock for "failing for a day"; omitted means push is off. */
  push?: { enabled: boolean; now: () => number };
  /** FB-65: the latest tunnel check; null before the first finishes. */
  remote?: () => RemoteHealth | null;
  /** FB-49: `GET /admin/v1/providers` for `status` and `doctor`; the route is 404 without it. */
  providers?: () => AdminProviders;
  /** FB-83 R8: the other computers this hub shows. */
  machines?: () => readonly Machine[];
  /** FB-116: whether no road leads to that computer now. */
  roadless?: (id: string) => boolean;
  /**
   * `POST /admin/v1/shutdown` (FB-82 X7): `ready` is false until boot finished (503); `run` is
   * called once the 202 response has been written and starts the same clean stop as SIGTERM
   * (a stop already under way ignores it). The route is 404 without it.
   */
  shutdown?: { ready: () => boolean; run: () => void };
}

/** A subscription that has failed for this long makes doctor warn (AD-74). */
export const PUSH_FAILING_MS = 24 * 3_600_000;

function pushHealth(db: Db, push: { enabled: boolean; now: () => number }) {
  try {
    return {
      enabled: push.enabled,
      subscriptions: countPush(db),
      failingForDay: countFailingSince(db, push.now() - PUSH_FAILING_MS),
    };
  } catch {
    return { enabled: push.enabled, subscriptions: 0, failingForDay: 0 };
  }
}

/** What this hub uses of another one beyond the link itself. */
const USED_FEATURES = [CORE_CONTROL_FEATURE, CORE_PROJECTS_FEATURE, CORE_BYTES_FEATURE];

/** `AdminStatus.machines`: absent without computers; no address and no label. */
function machineRows(
  machines: readonly Machine[],
  roadless: (id: string) => boolean,
): Pick<AdminStatus, "machines"> {
  if (machines.length === 0) return {};
  return {
    machines: machines.map(({ id, link, since, version, features, via, origin }) => ({
      // The road in use: through others, else its own address when it has one.
      ...(via?.length ? { via } : origin === "" ? {} : { via: [] }),
      ...(roadless(id) ? { noRoad: true } : {}),
      id,
      link,
      since,
      version,
      // Not known before that hub has been heard: nothing is called missing then.
      missing: features ? USED_FEATURES.filter((one) => !features.includes(one)) : [],
    })),
  };
}

/** `POST /admin/v1/debug/clock-jump` body: a jump of 1 ms up to one day. */
const ClockJumpBody = z.object({ ms: z.number().int().min(1).max(86_400_000) });
const LoseAnswersBody = z.object({ seconds: z.number().int().min(0).max(3600) });

function storeHealth(db: Db): "ok" | "failing" {
  try {
    db.prepare("SELECT 1").get();
    return "ok";
  } catch {
    return "failing";
  }
}

function counts(db: Db, auth: AuthState): AdminStatus["counts"] {
  try {
    return {
      devices: countRows(db, "devices"),
      projects: countRows(db, "projects"),
      sessions: countRows(db, "sessions"),
      sockets: auth.sockets.count(),
    };
  } catch {
    return { devices: 0, projects: 0, sessions: 0, sockets: auth.sockets.count() };
  }
}

/**
 * The local admin app (AD-29), served only on `$AGENT_HUB_HOME/admin.sock` (mode 0600),
 * never on TCP. It is how the CLI bootstraps the first device without a device key.
 */
export function buildAdmin(ctx: AdminContext): FastifyInstance {
  const app = Fastify({ logger: false, bodyLimit: 64 * 1024, return503OnClosing: false });
  installErrorHandling(app, ctx.log);

  app.post("/admin/v1/pairing-codes", async (request): Promise<AdminPairingCode> => {
    const parsed = AdminPairingRequest.safeParse(request.body ?? {});
    if (!parsed.success) {
      throw new ApiError(400, ErrorCodes.badRequest, "Body must be {target?, formFactor?}.");
    }
    return ctx.auth.createPairingCode(ctx.apiPort(), {
      ...parsed.data,
      remoteOrigin: ctx.meta().remoteOrigin ?? null,
    });
  });

  app.get("/admin/v1/status", async (): Promise<AdminStatus> => {
    const meta = ctx.meta();
    return {
      coreVersion: meta.coreVersion,
      apiVersion: meta.apiVersion,
      epoch: meta.epoch,
      pid: ctx.pid,
      startedAt: ctx.startedAt,
      ports: { api: ctx.apiPort(), hook: ctx.hookPort() },
      ...(ctx.apiIpv6 ? { apiIpv6: ctx.apiIpv6() } : {}),
      counts: counts(ctx.db, ctx.auth),
      health: {
        store: storeHealth(ctx.db),
        ...(ctx.push ? { push: pushHealth(ctx.db, ctx.push) } : {}),
        ...(ctx.remote?.() ? { remote: ctx.remote() } : {}),
      },
      ...machineRows(ctx.machines?.() ?? [], ctx.roadless ?? (() => false)),
    };
  });

  const census = ctx.census;
  if (census) {
    app.get("/admin/v1/census", async (): Promise<AdminCensus> => census());
  }

  const providers = ctx.providers;
  if (providers) {
    app.get("/admin/v1/providers", async (): Promise<AdminProviders> => providers());
  }

  const shutdown = ctx.shutdown;
  if (shutdown) {
    app.post("/admin/v1/shutdown", async (_request, reply) => {
      if (!shutdown.ready()) {
        throw new ApiError(503, ErrorCodes.internal, "The core is still starting.");
      }
      const body: AdminShutdown = { pid: ctx.pid, epoch: ctx.meta().epoch };
      // The stop closes this listener: it starts only once the answer has been written.
      reply.raw.once("finish", () => shutdown.run());
      return reply.code(202).header("connection", "close").send(body);
    });
  }

  const loseAnswers = ctx.loseAnswers;
  if (loseAnswers) {
    app.post("/admin/v1/debug/lose-answers", async (request, reply) => {
      const parsed = LoseAnswersBody.safeParse(request.body);
      if (!parsed.success) {
        throw new ApiError(400, ErrorCodes.badRequest, "Body must be {seconds: 0…3600}.");
      }
      loseAnswers(parsed.data.seconds);
      return reply.code(202).send({});
    });
  }

  if (ctx.dev) {
    app.post("/admin/v1/debug/clock-jump", async (request, reply) => {
      const parsed = ClockJumpBody.safeParse(request.body);
      if (!parsed.success) {
        throw new ApiError(400, ErrorCodes.badRequest, "Body must be {ms: integer 1…86400000}.");
      }
      ctx.log.info("clock_jump_requested", { ms: parsed.data.ms });
      ctx.onClockJump?.(parsed.data.ms);
      return reply.code(202).send({});
    });
  }

  app.setNotFoundHandler(async () => {
    throw new ApiError(404, ErrorCodes.notFound, "Unknown admin path.");
  });

  return app;
}
