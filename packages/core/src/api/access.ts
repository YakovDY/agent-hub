/**
 * What a device of each role may reach (FB-83, AD-121). A `person` device may do everything; a
 * `core` device (another hub) only what is listed `core` here. The tables deny by default: a
 * route, command or event that is not listed is a person's only. `access.test.ts` fails for a
 * registered route or a command nobody decided on.
 */
import { type CommandName, CommandNames, type EventType, EventTypes } from "@agent-hub/contract";

export type Access = "core" | "person";

/** The reads and writes of the token routes, by `METHOD pattern`; commands are listed below. */
export const ROUTE_ACCESS: Readonly<Record<string, Access>> = {
  // What the other hub's plugin reads.
  "GET /api/v1/snapshot": "core",
  "GET /api/v1/sessions/:sessionId/conversation": "core",
  "GET /api/v1/sessions/:sessionId/conversation/outline": "core",
  "GET /api/v1/sessions/:sessionId/subagents/:agentId/conversation": "core",
  "GET /api/v1/sessions/:sessionId/commands": "core",
  "GET /api/v1/sessions/:sessionId/context": "core",
  "GET /api/v1/projects/:projectId/history": "core",
  "GET /api/v1/projects/:projectId/commands": "core",
  "GET /api/v1/projects/:projectId/models": "core",
  "GET /api/v1/projects/:projectId/launch": "core",
  "GET /api/v1/providers/:provider/usage": "core",
  "GET /api/v1/attention": "core",
  "GET /api/v1/attention/:attentionId": "core",
  // FB-83 R5: for its own commands only; the handler checks it.
  "POST /api/v1/command-outcomes": "core",

  // The user's administration, and what later stories may open (files, uploads).
  "GET /api/v1/devices": "person",
  "GET /api/v1/folders": "person",
  "GET /api/v1/metrics/weekly": "person",
  "GET /api/v1/metrics/trend": "person",
  "GET /api/v1/push/key": "person",
  "GET /api/v1/updates": "person",
  "GET /api/v1/remote": "person",
  "GET /api/v1/pair/requests": "person",
  "GET /api/v1/machines": "person",
  "GET /api/v1/machines/discover": "person",
  "GET /api/v1/sessions/:sessionId/watchdog": "person",
  "GET /api/v1/sessions/:sessionId/artifacts": "person",
  "GET /api/v1/artifacts/:artifactId/content": "person",
  "GET /api/v1/sessions/:sessionId/file": "person",
  "POST /api/v1/uploads": "person",
  "DELETE /api/v1/uploads/:uploadId": "person",
  "GET /api/v1/uploads/:uploadId/content": "person",
};

/** Routes that take no device token: pairing, sign-in, meta and the event socket (its own frame). */
export const PUBLIC_ROUTES: ReadonlySet<string> = new Set([
  "GET /api/meta",
  "POST /api/v1/pair",
  "POST /api/v1/pair/requests",
  "POST /api/v1/pair/requests/:requestId/reveal",
  "POST /api/v1/pair/requests/:requestId/status",
  "POST /api/v1/auth/challenge",
  "POST /api/v1/auth/token",
  "GET /api/v1/events",
]);

/** Every command of the contract (the type makes a new one fail the build until decided). */
export const COMMAND_ACCESS: Readonly<Record<CommandName, Access>> = {
  [CommandNames.sessionsLaunch]: "core",
  [CommandNames.sessionsSendMessage]: "core",
  [CommandNames.sessionsInterrupt]: "core",
  [CommandNames.sessionsStop]: "core",
  [CommandNames.sessionsContinue]: "core",
  [CommandNames.sessionsSetModel]: "core",
  [CommandNames.sessionsMarkSeen]: "core",
  [CommandNames.attentionAnswer]: "core",
  [CommandNames.subagentsAskStatus]: "core",
  [CommandNames.subagentsMarkFalseAlarm]: "core",
  [CommandNames.providersRefreshUsage]: "core",
  // For itself only; the handler checks it.
  [CommandNames.devicesRevoke]: "core",
  [CommandNames.devicesRequestRights]: "core",
  [CommandNames.devicesSetRights]: "person",
  [CommandNames.machinesRegisterProject]: "person",
  [CommandNames.devicesCreatePairingCode]: "person",
  [CommandNames.devicesAnswerPairRequest]: "person",
  [CommandNames.remoteEnable]: "person",
  [CommandNames.remoteDisable]: "person",
  [CommandNames.machinesPair]: "person",
  [CommandNames.machinesCancelPairing]: "person",
  [CommandNames.machinesRename]: "person",
  [CommandNames.machinesReconnect]: "person",
  [CommandNames.machinesRemove]: "person",
  [CommandNames.pushSubscribe]: "person",
  [CommandNames.pushUnsubscribe]: "person",
  [CommandNames.pushTest]: "person",
  [CommandNames.projectsRegister]: "person",
  [CommandNames.projectsUpdate]: "person",
  [CommandNames.projectsSetActive]: "person",
  [CommandNames.projectsRemove]: "person",
  [CommandNames.sessionsRemove]: "person",
  [CommandNames.sessionsRemoveAsleep]: "person",
  [CommandNames.sessionsRestore]: "person",
  [CommandNames.sessionsRename]: "person",
  [CommandNames.updatesCheck]: "person",
  [CommandNames.updatesInstall]: "person",
  [CommandNames.updatesRollback]: "person",
};

/**
 * In the contract, access decided, no route yet (FB-104 builds them). Remove a name in the change
 * that registers its command.
 */
export const UNSERVED_COMMANDS: ReadonlySet<CommandName> = new Set([
  CommandNames.devicesRequestRights,
  CommandNames.devicesSetRights,
  CommandNames.machinesRegisterProject,
]);

/** Which event types a `core` device's socket carries. */
export const EVENT_ACCESS: Readonly<Record<EventType, Access>> = {
  [EventTypes.sessionAdded]: "core",
  [EventTypes.sessionUpdated]: "core",
  [EventTypes.sessionRemoved]: "core",
  [EventTypes.projectRegistered]: "core",
  [EventTypes.projectUpdated]: "core",
  [EventTypes.projectRemoved]: "core",
  [EventTypes.healthUpdated]: "core",
  [EventTypes.attentionOpened]: "core",
  [EventTypes.attentionUpdated]: "core",
  [EventTypes.attentionResolved]: "core",
  [EventTypes.subagentUpdated]: "core",
  [EventTypes.sessionCommandsChanged]: "core",
  [EventTypes.providerUpdated]: "core",
  [EventTypes.providerUsage]: "core",
  [EventTypes.devicePaired]: "person",
  [EventTypes.deviceRevoked]: "person",
  [EventTypes.deviceUpdated]: "person",
  [EventTypes.pairRequestsChanged]: "person",
  [EventTypes.machinesChanged]: "person",
  [EventTypes.artifactShared]: "person",
  [EventTypes.artifactUpdated]: "person",
  [EventTypes.watchdogLogged]: "person",
  [EventTypes.updatesChanged]: "person",
};

/** Whether a `core` device may call this route (`HEAD` is its `GET`). */
export function coreMayCall(method: string, route: string): boolean {
  const command = /^\/api\/v1\/commands\/(.+)$/.exec(route)?.[1];
  if (command !== undefined) {
    return (
      Object.hasOwn(COMMAND_ACCESS, command) && COMMAND_ACCESS[command as CommandName] === "core"
    );
  }
  const key = `${method === "HEAD" ? "GET" : method} ${route}`;
  return Object.hasOwn(ROUTE_ACCESS, key) && ROUTE_ACCESS[key] === "core";
}
