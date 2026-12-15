/** FB-49 P1: additive API v1 shapes for providers, usage, context and agent choice. */
import { describe, expect, it } from "vitest";
import * as contract from "../src/index.ts";
import {
  CommandNames,
  EventTypes,
  ProjectLaunch,
  ProviderInfo,
  ProvidersRefreshUsage,
  ProvidersRefreshUsageAccepted,
  ProviderUpdatedData,
  ProviderUsageData,
  Session,
  SessionContext,
  SessionContextDetail,
  SessionHistoryItem,
  SessionsContinue,
  SessionsLaunch,
  Snapshot,
  UsageSnapshot,
  v1Schemas,
} from "../src/index.ts";
import { fullManifest, sessionContext, usageSnapshot } from "./fixtures/provider-v2.ts";

const T = "2026-12-15T10:00:00.000Z";
const CMD = "cmd_01HZZZZZZZZZZZZZZZZZZZZZZZ";

const info = {
  id: "claude",
  name: "Claude Code",
  version: "1.0.0",
  state: "on",
  capabilities: fullManifest.capabilities,
  texts: fullManifest.texts,
  notices: [{ code: "no_hooks", tone: "warn" }],
};

const oldSnapshot = {
  epoch: "ep_01HZZZZZZZZZZZZZZZZZZZZZZZ",
  seq: 0,
  generatedAt: T,
  core: { version: "1", startedAt: T, reconciledAt: T },
  health: contract.DEFAULT_HEALTH,
  projects: [],
  sessions: [],
  attention: [],
  subagents: [],
};

describe("old shapes still parse", () => {
  it("snapshot without providers", () => {
    expect(Snapshot.safeParse(oldSnapshot).success).toBe(true);
    expect(Snapshot.safeParse({ ...oldSnapshot, providers: [info] }).success).toBe(true);
  });

  it("launch with permissionMode and no provider/options", () => {
    const body = { commandId: CMD, projectId: "prj_1", prompt: "hi", permissionMode: "plan" };
    expect(SessionsLaunch.parse(body)).toEqual(body);
  });

  it("continue with permissionMode and no options", () => {
    const body = { commandId: CMD, sessionId: "s", text: "go", permissionMode: "plan" };
    expect(SessionsContinue.parse(body)).toEqual(body);
  });

  it("history item and session without the new fields", () => {
    const item = {
      sessionId: "s",
      projectId: "p",
      title: null,
      relativeCwd: "",
      state: "asleep",
      removed: false,
      lastActivityAt: T,
      createdAt: null,
      origin: null,
      gitBranch: null,
    };
    expect(SessionHistoryItem.safeParse(item).success).toBe(true);
    expect(SessionHistoryItem.safeParse({ ...item, provider: "demo" }).success).toBe(true);
    expect("context" in Session.shape).toBe(true);
    expect(Session.shape.context.safeParse(undefined).success).toBe(true);
    expect(Session.shape.context.safeParse(null).success).toBe(true);
    expect(Session.shape.context.safeParse(sessionContext).success).toBe(true);
  });
});

describe("new fields", () => {
  it("launch and continue carry provider and options", () => {
    const launch = {
      commandId: CMD,
      projectId: "prj_1",
      prompt: "hi",
      provider: "demo",
      options: { permissions: "plan" },
    };
    expect(SessionsLaunch.parse(launch)).toEqual(launch);
    expect(SessionsLaunch.safeParse({ ...launch, provider: "Demo" }).success).toBe(false);
    const cont = { commandId: CMD, sessionId: "s", text: "go", options: { permissions: "auto" } };
    expect(SessionsContinue.parse(cont)).toEqual(cont);
  });

  it("provider info, launch, context detail and usage shapes", () => {
    expect(ProviderInfo.parse(info).id).toBe("claude");
    expect(ProviderInfo.safeParse({ ...info, state: "weird" }).success).toBe(false);
    const launch = {
      providers: [
        {
          provider: "claude",
          available: true,
          markersMatch: true,
          options: [
            {
              id: "permissions",
              kind: "choice",
              labelCode: "option.permissions",
              choices: [{ value: "plan", labelCode: "perm.plan" }],
              default: null,
            },
          ],
        },
      ],
    };
    expect(ProjectLaunch.parse(launch)).toEqual(launch);
    expect(SessionContext.parse(sessionContext)).toEqual(sessionContext);
    expect(
      SessionContextDetail.parse({
        categories: [{ id: "free", label: "Free", tokens: 10, kind: "free" }],
      }).categories,
    ).toHaveLength(1);
    expect(UsageSnapshot.parse(usageSnapshot)).toEqual(usageSnapshot);
  });

  it("event data and refresh command", () => {
    expect(ProviderUpdatedData.parse({ provider: info }).provider.id).toBe("claude");
    expect(ProviderUsageData.parse({ provider: "claude", usage: null }).usage).toBeNull();
    expect(
      ProviderUsageData.parse({ provider: "claude", usage: usageSnapshot }).usage,
    ).not.toBeNull();
    expect(ProvidersRefreshUsage.parse({ commandId: CMD, provider: "claude" }).provider).toBe(
      "claude",
    );
    expect(
      ProvidersRefreshUsageAccepted.parse({
        commandId: CMD,
        status: "accepted",
        result: { usage: null },
      }).status,
    ).toBe("accepted");
    expect(CommandNames.providersRefreshUsage).toBe("providers.refreshUsage");
    expect(EventTypes.providerUpdated).toBe("provider.updated");
    expect(EventTypes.providerUsage).toBe("provider.usage");
  });
});

describe("v1Schemas", () => {
  it("holds the new names and no v2 name", () => {
    for (const name of [
      "ProviderInfo",
      "UsageSnapshot",
      "SessionContext",
      "ProjectLaunch",
      "LaunchCandidate",
      "OptionDescriptor",
      "ProviderUpdatedData",
      "ProviderUsageData",
      "ProvidersRefreshUsage",
      "ProvidersRefreshUsageAccepted",
    ]) {
      expect(name in v1Schemas).toBe(true);
    }
    for (const name of ["Manifest", "OpMessage", "ResultMessage", "EventMessage", "HelloMessage"]) {
      expect(name in v1Schemas).toBe(false);
    }
  });
});
