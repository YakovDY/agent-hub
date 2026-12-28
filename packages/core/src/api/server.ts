import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type CommandName,
  ErrorCodes,
  type Health,
  type Meta,
  type ProviderInfo,
  type SessionContextDetail,
  type Snapshot,
} from "@agent-hub/contract";
import fastifyStatic from "@fastify/static";
import fastifyWebsocket from "@fastify/websocket";
import Fastify, { type FastifyInstance } from "fastify";
import type { ArtifactService } from "../domain/artifacts.ts";
import type { AttentionService } from "../domain/attention/requests.ts";
import type { ConversationService } from "../domain/conversation.ts";
import type { ConversationHub } from "../domain/conversation-hub.ts";
import type { DeviceName } from "../domain/device-name.ts";
import type { FolderRunner } from "../domain/folders-child.ts";
import type { ProjectHistory } from "../domain/history.ts";
import type { OwnInterface } from "../domain/interface-child.ts";
import type { MachineFiles } from "../domain/machine-bytes.ts";
import type { Metrics } from "../domain/metrics/index.ts";
import type { Roster } from "../domain/roster.ts";
import type { HubUse } from "../domain/updates/busy.ts";
import type { UploadService } from "../domain/uploads.ts";
import type { WatchdogApi } from "../domain/watchdog/watchdog.ts";
import type { EventBus } from "../events/bus.ts";
import type { Logger } from "../log.ts";
import type { Db } from "../store/db.ts";
import { registerArtifactRoutes } from "./artifact-routes.ts";
import { registerAttentionCommands } from "./attention-commands.ts";
import { registerAttentionRoutes } from "./attention-routes.ts";
import type { AuthState } from "./auth/state.ts";
import { registerAuthRoutes } from "./auth-routes.ts";
import { BODY_LIMIT_BYTES, bodyLimitOf } from "./body-limits.ts";
import {
  type MachineCommands,
  registerCommandOutcomesRoute,
  registerDeviceCommands,
} from "./commands.ts";
import { registerConversationRoutes } from "./conversation-routes.ts";
import type { Foreign } from "./depth.ts";
import { registerDeviceRoutes } from "./devices-routes.ts";
import { ApiError, installErrorHandling, isApiPath } from "./errors.ts";
import { registerEventsSocket, WS_MAX_PAYLOAD_BYTES, type WsTimings } from "./events-socket.ts";
import { registerFoldersRoute } from "./folders-route.ts";
import { type GatewayPort, type GatewayTimings, registerGateway } from "./gateway/routes.ts";
import { registerHistoryRoute } from "./history-route.ts";
import { installHostGuard } from "./host-guard.ts";
import { registerHubRoutes } from "./hub-routes.ts";
import {
  type MachineProjectsPort,
  type MachinesPort,
  registerMachineProjectRoutes,
  registerMachinesRoutes,
} from "./machines-routes.ts";
import { registerMetricsRoute } from "./metrics-route.ts";
import { registerOwnInterface } from "./own-interface.ts";
import { registerPairRequestRoutes } from "./pair-requests-routes.ts";
import { registerProjectCommands } from "./project-commands.ts";
import {
  registerProjectCommandsRoute,
  registerProjectLaunchRoute,
  registerProjectModelsRoute,
} from "./project-commands-route.ts";
import type { PushSender } from "./push/sender.ts";
import { registerPushRoutes } from "./push-routes.ts";
import { type RemoteAccessPort, registerRemoteRoutes } from "./remote-routes.ts";
import { recheckDevice } from "./request-auth.ts";
import { registerRightsCommands } from "./rights-commands.ts";
import { registerSessionCommands } from "./session-commands.ts";
import { registerSessionCommandsRoute } from "./session-commands-route.ts";
import { registerSnapshotRoute } from "./snapshot-route.ts";
import { registerSteerCommands, type SteerContext } from "./steer-commands.ts";
import type { ProjectModelsPort, SessionCommandsPort } from "./steer-ports.ts";
import { registerUpdatesRoutes, type UpdatesPort } from "./updates-routes.ts";
import { registerUploadRoutes } from "./upload-routes.ts";
import { registerWatchdogCommands } from "./watchdog-commands.ts";
import { registerWatchdogRoutes } from "./watchdog-routes.ts";

export { BODY_LIMIT_BYTES } from "./body-limits.ts";

/** `packages/web/dist/`, from both `src/api/` and `dist/api/`. */
export const DEFAULT_WEB_DIST = fileURLToPath(new URL("../../../web/dist/", import.meta.url));

export interface ApiAnswer {
  method: string;
  route: string | undefined;
  status: number;
  /** A string, a buffer, a stream or nothing, as Fastify is about to send it. */
  payload: unknown;
  query: unknown;
  body: unknown;
}

export interface ApiContext {
  /** `remoteOrigin` (AD-71) is the one source of the tunnel origin; null leaves it to `allowedHosts`. */
  meta: () => Meta;
  log: Logger;
  /** Built web client; when it has no `index.html`, non-`/api` paths answer 503. */
  webDist?: string;
  /** FB-106: the folder of one's own interface; absent: none is set. */
  ownInterface?: OwnInterface;
  db: Db;
  bus: EventBus;
  /** Codes, nonces, tokens, rate buckets, sockets and revocation (one object, AD-30). */
  auth: AuthState;
  /**
   * FB-83 (AD-125): what belongs to another machine and is therefore kept from `core` devices.
   * Absent: nothing does.
   */
  foreign?: Foreign;
  /** FB-83 R5: commands of another computer's sessions and projects; absent: none are. */
  machineCommands?: MachineCommands;
  /** FB-83: the user saw a turn end; a machine's session passes it on. */
  seen?: (sessionId: string, turnEndAt: number) => void;
  /** Called for every route as it is registered (the role test walks them). */
  onRoute?: (method: string, url: string) => void;
  /** Called for every command as it is registered, with the schema its body is parsed by. */
  onCommand?: (name: CommandName, schema: unknown, bodyLimit: number | undefined) => void;
  /**
   * Called with every answer about to be sent; tests compare it with the contract's description
   * (`routes.ts`). `route` is the registered pattern, undefined for an unrouted request.
   */
  onAnswer?: (answer: ApiAnswer) => void;
  /** The bound API port (a getter: tests listen on port 0). */
  apiPort: () => number;
  /** `config.allowedHosts`, added to `localhost:<apiPort>` and `127.0.0.1:<apiPort>`. */
  allowedHosts: readonly string[];
  /** `config.trustForwardedHost` (default true). */
  trustForwardedHost?: boolean;
  wsTimings?: Partial<WsTimings>;
  /** Project rules: `$HOME` for `~` and the forbidden-root check; roster window for removal. */
  projects: { homeDir: string; rosterWindowMs: number };
  /** FB-97: the folder listing's child-process runner (default: the core's shared one). */
  folderRunner?: FolderRunner;
  /** `Snapshot.core`: version, start time and last reconcile (= start until story 1.7). */
  snapshotCore: () => Snapshot["core"];
  /** FB-126: this computer's name (`hub.configure`). */
  deviceName?: DeviceName;
  /** Current `Health` (the roster's `agentsPoll`; other sources arrive in later stories). */
  health: () => Health;
  /** The roster reducer: snapshot sessions, removal, forgetting a removed project's sessions. */
  roster: Roster;
  /** Project history (read on request, cached 30 s per project). */
  history: ProjectHistory;
  /** FB-94: the name of the agent whose history is waited for, for its error message. */
  historyName?: () => string | null;
  /** Conversation pages (read on request through the transcript adapter, never stored). */
  conversation: ConversationService;
  /** Live conversation subscriptions of event sockets (unsequenced frames, AD-38). */
  conversationHub: ConversationHub;
  /** OKR metrics: the weekly read, and censoring a removed project's waits. */
  metrics: Metrics;
  /**
   * Launcher, host links and the Swttch send path behind the E02 steer commands (launch,
   * message, interrupt, stop).
   */
  steer: SteerContext;
  /** Attention requests (E03): snapshot field, routes and `attention.answer`. */
  attention: AttentionService;
  /** Tracked subagents (E04): snapshot field, `Session.subagentCounts`, `subagent.updated`. */
  watchdog: WatchdogApi;
  /** Session command lists for the composer's autocomplete (FB-24); memory only. */
  commands: SessionCommandsPort;
  /** FB-68: models and effort levels per project root. */
  models: ProjectModelsPort;
  /** Shared artifacts (E02 story 6): the index, content and mentioned-file routes. */
  artifacts: ArtifactService;
  /** FB-62: uploaded files, kept 12 h in the state dir (the upload routes). */
  uploads: UploadService;
  /** FB-83 R6: files of other computers' sessions; absent: there are none. */
  machineFiles?: MachineFiles;
  /** Web Push (E06 story 3, AD-74): the key, the subscription checks and the sender. */
  push: PushContext;
  /** FB-49 (AD-111): `Snapshot.providers`, from the provider runtime; absent leaves the field out. */
  providers?: () => ProviderInfo[];
  /** FB-49 P6: launch candidates of a project (`GET /projects/:id/launch`); absent: no route. */
  launch?: Pick<LaunchService, "candidates">;
  /** FB-49 P8: usage limits of providers (`GET /providers/:id/usage`, `providers.refreshUsage`). */
  usage?: Pick<UsageService, "get" | "has" | "refresh">;
  /**
   * FB-49 P11: the category breakdown of a session's context window, through the provider
   * gateway (`GET /sessions/:id/context`); null: the provider has none now. Absent: no route.
   */
  sessionContext?: (sessionId: string) => Promise<SessionContextDetail | null>;
  /** FB-99: the hub's own address (`GET /remote`, `remote.*`); absent: no route. */
  remote?: RemoteAccessPort;
  /** FB-64: the hub's own update (`GET /updates`, `updates.*`); absent: no route. */
  updates?: UpdatesPort;
  /** FB-108: told of requests and running commands, so an update waits for a free hub. */
  use?: HubUse;
  /** FB-83: the machines (other hubs): `/machines*` and `machines.*`; absent: no route. */
  machines?: MachinesPort;
  /** FB-116: the computers reachable through this one; absent: no road and no `/links`. */
  gateway?: GatewayPort;
  /** Tests inject short timeouts and small limits. */
  gatewayLimits?: Partial<GatewayTimings>;
  /** FB-104: folders and projects of another computer; absent: no route. */
  machineProjects?: MachineProjectsPort;
}

export interface PushContext {
  /** `config.pushEnabled`; false refuses `push.subscribe` and `push.test`. */
  enabled: boolean;
  /** The hub's VAPID public key (application server key), base64url. */
  vapidPublicKey: string;
  /** `config.pushEndpointHosts`. */
  endpointHosts: readonly string[];
  /** Sends `push.test`; the attention pushes go through the same sender. */
  sender: PushSender;
}

import type { LaunchService } from "../providers/launch.ts";
import type { UsageService } from "../providers/usage.ts";
import { CONTENT_SECURITY_POLICY } from "./csp.ts";
import { registerSessionContextRoute } from "./session-context-route.ts";
import { registerUsageRoutes } from "./usage-routes.ts";

export { CONTENT_SECURITY_POLICY };

/** Files that must be revalidated on every load so a new build is picked up. */
const NO_CACHE_FILES = new Set(["index.html", "sw.js", "sw-push.js", "manifest.webmanifest"]);

/**
 * Watches an unconsumed request body and resolves true as soon as it passes the cap, false
 * when it ends (or fails) under it. Listeners are removed once decided; the stream keeps
 * flowing, so Node discards whatever else arrives.
 */
function bodyExceedsLimit(
  raw: NodeJS.ReadableStream & { readableEnded?: boolean },
): Promise<boolean> {
  if (raw.readableEnded) return Promise.resolve(false);
  return new Promise((resolve) => {
    let total = 0;
    const decide = (over: boolean) => {
      raw.off("data", onData);
      raw.off("end", onEnd);
      raw.off("error", onEnd);
      resolve(over);
    };
    const onData = (chunk: Buffer | string) => {
      total += chunk.length;
      if (total > BODY_LIMIT_BYTES) decide(true);
    };
    const onEnd = () => decide(false);
    raw.on("data", onData);
    raw.on("end", onEnd);
    raw.on("error", onEnd);
  });
}

/**
 * Last path segment has a file extension (`/assets/x.js`), unlike client routes. A plugin's
 * session id may hold dots (`<machine>:p.codex.s1`, FB-83); its colon tells it from a file.
 */
function looksLikeFile(url: string): boolean {
  const last = (url.split("?", 1)[0] ?? "").split("/").at(-1) ?? "";
  return /\.[A-Za-z0-9]+$/.test(last) && !/:|%3a/i.test(last);
}

/**
 * How long a whole request (headers and body) may take to arrive. The largest upload (100 MB)
 * fits at about 0.5 Mbit/s; a body that never ends is cut off.
 */
export const REQUEST_TIMEOUT_MS = 30 * 60_000;

/** The interface API on the API port: `/api/meta`, the error envelope and the web client. */
export async function buildApi(ctx: ApiContext): Promise<FastifyInstance> {
  // `return503OnClosing` would answer with Fastify's own body, outside the error envelope;
  // requests that still arrive while closing are served normally instead.
  const app = Fastify({
    logger: false,
    bodyLimit: BODY_LIMIT_BYTES,
    return503OnClosing: false,
    requestTimeout: REQUEST_TIMEOUT_MS,
  });
  installErrorHandling(app, ctx.log);
  app.decorateRequest("deviceId", null);
  app.decorateRequest("deviceRole", null);
  // Before any route is registered, so every one gets it.
  app.addHook("preHandler", recheckDevice(ctx));
  const { use } = ctx;
  if (use) {
    // After the token and role are known; the raw `close` also comes for a broken upload.
    app.addHook("preHandler", async (request, reply) => {
      use.request(
        {
          method: request.method,
          route: request.routeOptions.url ?? "",
          role: request.deviceRole,
          query: (request.query ?? {}) as Record<string, unknown>,
        },
        (done) => reply.raw.once("close", done),
      );
    });
  }
  const { onRoute } = ctx;
  if (onRoute) {
    app.addHook("onRoute", (route) => {
      for (const method of [route.method].flat()) onRoute(method, route.url);
    });
  }

  // The plugin's own `onRequest` only marks upgrade requests (so a refused upgrade's socket is
  // destroyed after the error answer); it must run before any check that can refuse one.
  await app.register(fastifyWebsocket, { options: { maxPayload: WS_MAX_PAYLOAD_BYTES } });

  // First check of all: the Host check (and the 127.0.0.1 HTML redirect) for every request.
  installHostGuard(app, {
    apiPort: ctx.apiPort,
    allowedHosts: ctx.allowedHosts,
    // Read per request: `remote.enable` changes it while the core runs (FB-99).
    get remoteOrigin() {
      return ctx.meta().remoteOrigin ?? null;
    },
    trustForwardedHost: ctx.trustForwardedHost ?? true,
  });

  // AD-80 on every response (errors, static files and the shell included). A route that set
  // its own value keeps it: the artifact route's `sandbox; default-src 'none'` is never replaced.
  app.addHook("onSend", async (request, reply, payload) => {
    if (!reply.hasHeader("content-security-policy")) {
      reply.header("content-security-policy", CONTENT_SECURITY_POLICY);
    }
    if (!reply.hasHeader("x-content-type-options")) {
      reply.header("x-content-type-options", "nosniff");
    }
    if (!reply.hasHeader("referrer-policy")) reply.header("referrer-policy", "no-referrer");
    if (isApiPath(request.url) && !reply.hasHeader("cache-control")) {
      reply.header("cache-control", "no-store");
    }
    ctx.onAnswer?.({
      method: request.method,
      route: request.routeOptions.url,
      status: reply.statusCode,
      payload,
      query: request.query,
      body: request.body,
    });
    return payload;
  });

  // A declared length is refused before any routing, for every method and path.
  app.addHook("onRequest", async (request) => {
    const declared = Number(request.headers["content-length"] ?? 0);
    const limit = bodyLimitOf(request.url);
    if (declared > limit) {
      throw new ApiError(400, ErrorCodes.badRequest, `Request body exceeds ${limit / 1024} KiB.`);
    }
  });

  app.get("/api/meta", async () => ctx.meta());

  registerAuthRoutes(app, ctx);
  registerDeviceRoutes(app, ctx);
  registerDeviceCommands(app, ctx);
  registerCommandOutcomesRoute(app, ctx);
  registerRightsCommands(app, ctx);
  registerPairRequestRoutes(app, ctx);
  registerPushRoutes(app, ctx);
  registerSnapshotRoute(app, ctx);
  registerHubRoutes(app, ctx);
  registerProjectCommands(app, ctx);
  registerSessionCommands(app, ctx);
  registerSteerCommands(app, ctx, ctx.steer);
  registerWatchdogCommands(app, ctx);
  registerWatchdogRoutes(app, ctx);
  registerSessionCommandsRoute(app, ctx);
  registerProjectCommandsRoute(app, ctx);
  registerFoldersRoute(app, ctx);
  registerProjectModelsRoute(app, ctx);
  registerProjectLaunchRoute(app, ctx);
  registerUsageRoutes(app, ctx);
  registerUpdatesRoutes(app, ctx);
  registerRemoteRoutes(app, ctx);
  registerMachinesRoutes(app, ctx);
  registerMachineProjectRoutes(app, ctx);
  registerSessionContextRoute(app, ctx);
  registerHistoryRoute(app, ctx);
  registerConversationRoutes(app, ctx);
  registerMetricsRoute(app, ctx);
  registerAttentionRoutes(app, ctx);
  registerAttentionCommands(app, ctx);
  registerArtifactRoutes(app, ctx);
  registerUploadRoutes(app, ctx);
  registerEventsSocket(app, ctx);
  registerGateway(app, ctx);

  const webDist = ctx.webDist ?? DEFAULT_WEB_DIST;
  const webBuilt = existsSync(join(webDist, "index.html"));
  if (webBuilt) {
    await app.register(fastifyStatic, {
      root: webDist,
      prefix: "/",
      // Files are looked up per request, so a rebuild while the core runs serves the new
      // index.html with its new hashed assets; missing files fall through to the handler below.
      wildcard: true,
      index: ["index.html"],
      setHeaders(reply, path) {
        const name = path.split("/").at(-1) ?? "";
        if (NO_CACHE_FILES.has(name)) reply.header("cache-control", "no-cache");
      },
    });
  } else {
    ctx.log.warn("web_not_built", {});
  }

  await registerOwnInterface(app, ctx.ownInterface);

  app.setNotFoundHandler(async (request, reply) => {
    // Unrouted requests skip body parsing, so a streamed body (no declared length) is
    // measured here: over the cap it is 400 `bad_request` on every path, like a declared one.
    // An upgrade request has no body stream to wait for.
    if (request.raw.headers.upgrade === undefined && (await bodyExceedsLimit(request.raw))) {
      throw new ApiError(400, ErrorCodes.badRequest, "Request body exceeds 64 KiB.");
    }
    if (isApiPath(request.url)) {
      throw new ApiError(404, ErrorCodes.notFound, "Unknown API path.");
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      throw new ApiError(404, ErrorCodes.notFound, "Not found.");
    }
    // A missing file (old hashed asset, typo'd icon) must not get the shell: the service
    // worker would cache that HTML under the asset URL.
    if (looksLikeFile(request.url)) {
      throw new ApiError(404, ErrorCodes.notFound, "Not found.");
    }
    if (!webBuilt) {
      return reply
        .code(503)
        .type("text/plain; charset=utf-8")
        .send("agent-hub web client is not built. Run `npm run build`.\n");
    }
    // Client-side routes: every extension-less non-/api path gets the shell.
    return reply.header("cache-control", "no-cache").sendFile("index.html");
  });

  return app;
}
