/** FB-83 R7a: the computer's label and states, and the pages of pairing. */
import {
  type AttentionSummary,
  DEFAULT_HEALTH,
  type Machine,
  type MachinePairing,
  type Project,
  type ProviderInfo,
  type Session,
} from "@agent-hub/contract";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client.ts";
import { t } from "../i18n/uk.ts";
import { AttentionList } from "../pages/AttentionPage.tsx";
import { MachineReadOnly } from "../pages/ConversationPage.tsx";
import { HomePage } from "../pages/HomePage.tsx";
import { ProjectItem } from "../pages/ProjectsSettings.tsx";
import { PhoneSessionList } from "../phone/PhoneSessions.tsx";
import { effectiveProviders } from "../providers/capabilities.ts";
import { machineById } from "../providers/machines.ts";
import { BARE_INFO, FULL_INFO } from "../testing/provider-fixtures.ts";
import { addStep, ChooseMachine, machineErrorText, PairingProgress } from "./AddMachineDialog.tsx";
import { AttentionCard } from "./AttentionCard.tsx";
import { unreadText } from "./AttentionRequest.tsx";
import { ConversationTitle } from "./ConversationTitle.tsx";
import { MachineRow } from "./MachinesCard.tsx";
import { liveRequests, PairRequestView, swallowEnter } from "./PairRequestDialog.tsx";
import { isLoopbackHost, RemoteAccessView, remoteProblemView } from "./RemoteAccessSection.tsx";

const T = "2026-12-01T10:00:00.000Z";
const rosterState = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock("../app-state.ts", () => ({ useRoster: () => rosterState.current }));

const link = (state: "online" | "offline") => ({
  label: "Мій ПК",
  link: state,
  since: T,
  lastSeenAt: T,
  version: "0.3.0",
  os: "windows" as const,
});
const PC = (state: "online" | "offline" = "online"): ProviderInfo => ({
  ...BARE_INFO,
  id: "pc",
  name: "Remote",
  capabilities: { sessions: true, history: true },
  machine: link(state),
});
const providers = (state: "online" | "offline" = "online") =>
  effectiveProviders([FULL_INFO, PC(state)]);

const project = (n: number, owner?: string): Project => ({
  projectId: `prj_${n}`,
  name: "A very long project name that must stay whole",
  rootPath: "C:\\work\\shop",
  color: "#3E63DD",
  active: true,
  shape: "dome",
  ignoredFolders: ["node_modules"],
  sleepSweepMs: null,
  groupAsleep: true,
  createdAt: T,
  updatedAt: T,
  ...(owner === undefined ? {} : { provider: owner }),
});

function sidebar(projects: Project[], list: ProviderInfo[]): string {
  rosterState.current = {
    projects,
    sessions: [],
    health: DEFAULT_HEALTH,
    phase: "live",
    attention: [],
    subagents: [],
    providers: list,
  };
  return renderToStaticMarkup(<HomePage />);
}

describe("sidebar", () => {
  it("shows nothing new without a computer", () => {
    const html = sidebar([project(1)], [FULL_INFO]);
    expect(html).not.toContain("machine");
  });

  it("labels the computer's group, keeps the name whole and offers no launch there", () => {
    const html = sidebar([project(1), project(2, "pc")], [FULL_INFO, PC()]);
    expect(html).toContain('<span class="machine-label"> · Мій ПК</span>');
    expect(html).toContain("A very long project name that must stay whole");
    expect(html).toContain("group-name has-machine");
    expect(html).not.toContain('href="/projects/prj_2/launch"');
    expect(html).toContain('href="/projects/prj_1/launch"');
    expect(html).not.toContain("не в мережі");
  });

  it("says once at the header that the computer is away", () => {
    const html = sidebar([project(2, "pc")], [FULL_INFO, PC("offline")]);
    expect(html.match(/не в мережі з/g)).toHaveLength(1);
  });
});

describe("phone, settings, chat", () => {
  it("labels the phone's project row and session crumb", () => {
    rosterState.current = { providers: null };
    const session = {
      sessionId: "pc:1",
      projectId: "prj_2",
      title: "Fix",
      state: "asleep",
      live: false,
      activity: { kind: "idle", since: T },
      subagentCounts: { flagged: 0, silent: 0 },
      attentionCount: 0,
      relativeCwd: "",
      steer: {},
      holder: "none",
      origin: "terminal",
    } as unknown as Session;
    const html = renderToStaticMarkup(
      <PhoneSessionList
        sessions={[session]}
        projects={[{ ...project(2, "pc"), groupAsleep: false }]}
        now={Date.parse(T)}
        providers={providers()}
      />,
    );
    expect(html.match(/machine-label/g)).toHaveLength(2);
  });

  it("settings: no remove, folders read-only for a computer's project", () => {
    const foreign = renderToStaticMarkup(
      <ProjectItem project={project(2, "pc")} providers={providers()} />,
    );
    expect(foreign).not.toContain(`>${t("projects.remove")}<`);
    expect(foreign).toContain(t("machines.project.keep", { name: "Мій ПК" }));
    expect(foreign).toContain(t("machines.project.folders", { name: "Мій ПК" }));
    expect(foreign).not.toContain('name="ignored-folder"');
    const own = renderToStaticMarkup(<ProjectItem project={project(1)} providers={providers()} />);
    expect(own).toContain(`>${t("projects.remove")}<`);
    expect(own).toContain('name="ignored-folder"');
  });

  it("chat header and the composer's place", () => {
    const head = renderToStaticMarkup(
      <ConversationTitle title="Fix" projectName="Shop" machineLabel="Мій ПК" />,
    );
    expect(head).toContain("· Мій ПК");
    const local = renderToStaticMarkup(<ConversationTitle title="Fix" projectName="Shop" />);
    expect(local).not.toContain("machine");
    const line = renderToStaticMarkup(<MachineReadOnly machine={machineById(providers(), "pc")} />);
    expect(line).toContain(t("machines.readOnly", { name: "Мій ПК" }));
  });
});

const summary = (answerable: boolean): AttentionSummary => ({
  id: "att_1",
  sessionId: "pc:1",
  projectId: "prj_2",
  agentId: null,
  kind: "permission",
  toolName: "Bash",
  toolUseId: null,
  state: "open",
  channel: answerable ? "route" : "none",
  answerable,
  answerAt: null,
  openedAt: T,
  resolvedAt: null,
  resolvedBy: null,
  decision: null,
  deviceName: null,
});

describe("attention", () => {
  it("lists an unreachable request with its reason", () => {
    const html = renderToStaticMarkup(
      <AttentionList
        attention={[summary(false)]}
        projects={[project(2, "pc")]}
        sessions={[]}
        now={Date.parse(T)}
        providers={providers("offline")}
      />,
    );
    expect(html).toContain("«Мій ПК» не в мережі");
    expect(html).toContain("machine-label");
  });

  it("card: the reason, and no endless loading", () => {
    const html = renderToStaticMarkup(
      <AttentionCard
        summary={summary(false)}
        detail={null}
        project={project(2, "pc")}
        session={undefined}
        resolved={null}
        now={Date.parse(T)}
        busy={false}
        error={null}
        onAllow={() => {}}
        onDeny={() => {}}
        onAnswer={() => {}}
        machine={machineById(providers("offline"), "pc")}
        blocked
      />,
    );
    expect(html).toContain("«Мій ПК» не в мережі");
    expect(html).toContain("machine-label");
    expect(html).not.toContain(t("common.loading"));
  });
});

describe("a detail that could not be read", () => {
  it("is worded without codes, for a computer and for an on-demand request", () => {
    const pc = machineById(providers(), "pc");
    expect(unreadText(pc)).toContain("«Мій ПК»");
    expect(unreadText(null)).toBe(t("attention.unread"));
  });

  it("offers a retry and no answer", () => {
    const html = renderToStaticMarkup(
      <AttentionCard
        summary={summary(true)}
        detail={null}
        project={project(2, "pc")}
        session={undefined}
        resolved={null}
        now={Date.parse(T)}
        busy={false}
        error={t("attention.unread")}
        onAllow={() => {}}
        onDeny={() => {}}
        onAnswer={() => {}}
        onRetry={() => {}}
      />,
    );
    expect(html).toContain(t("attention.unread"));
    expect(html).toContain(`>${t("common.retry")}<`);
    expect(html).not.toContain(`>${t("attention.allow")}<`);
    expect(html).not.toContain(t("common.loading"));
  });
});

const pairing = (state: MachinePairing["state"], reason: string | null = null): MachinePairing => ({
  pairingId: "mp_01J00000000000000000000000",
  origin: "https://pc.tail.ts.net:47843",
  label: "desk",
  code: "042137",
  state,
  reason,
  expiresAt: T,
});
const machine: Machine = {
  ...link("offline"),
  id: "pc",
  origin: "https://pc.tail.ts.net:47843",
  addedAt: T,
};
const nothing = () => {};

describe("add dialog", () => {
  it("follows the pairing", () => {
    expect(addStep(null, [], []).kind).toBe("choose");
    const started = pairing("pending");
    expect(addStep(started, [started], []).kind).toBe("waiting");
    expect(addStep(started, [pairing("declined")], []).kind).toBe("declined");
    expect(addStep(started, [pairing("expired")], []).kind).toBe("expired");
    expect(addStep(started, [pairing("failed", "machine_known")], [])).toMatchObject({
      kind: "failed",
      text: t("machines.error.machine_known"),
    });
    expect(addStep(started, [], [machine])).toEqual({ kind: "done", name: "Мій ПК" });
    expect(addStep(started, [], []).kind).toBe("choose");
  });

  it("shows the digits large while waiting", () => {
    const html = renderToStaticMarkup(
      <PairingProgress
        step={{ kind: "waiting", pairing: pairing("pending") }}
        onCancel={nothing}
        onRetry={nothing}
        onClose={nothing}
      />,
    );
    expect(html).toContain("042 137");
    expect(html).toContain(t("machines.dialog.confirmThere", { name: "desk" }));
  });

  it("words every refusal without its code", () => {
    for (const code of [
      "machine_not_found",
      "machine_unreachable",
      "machine_outdated",
      "hub_outdated",
      "machine_is_self",
      "machine_known",
      "machine_address_invalid",
      "machine_link_invalid",
      "machine_pairing_refused",
      "machine_pairing_not_found",
    ]) {
      const text = machineErrorText(code);
      expect(text).not.toBe(t("machines.error.generic"));
      expect(text).not.toContain(code);
    }
    expect(machineErrorText("machine_pairing_refused", { code: "pairing_unavailable" })).toBe(
      t("machines.error.pairing_unavailable"),
    );
    for (const inner of ["expired", "pair_request_mismatch"]) {
      expect(machineErrorText("machine_pairing_refused", { code: inner })).not.toBe(
        t("machines.error.machine_pairing_refused"),
      );
    }
    expect(machineErrorText("something_new")).toBe(t("machines.error.generic"));
  });

  it("lists hubs, computers without one and a link field", () => {
    const html = renderToStaticMarkup(
      <ChooseMachine
        search={{
          kind: "found",
          result: {
            hubs: [
              {
                origin: "https://a:47843",
                name: "desk",
                os: "windows",
                version: "0.3.0",
                state: "ready",
                known: false,
              },
              {
                origin: "https://b:47843",
                name: "old",
                os: null,
                version: "0.1.0",
                state: "outdated",
                known: false,
              },
            ],
            silent: [{ name: "laptop", os: "linux" }],
            problem: null,
          },
        }}
        busy={false}
        error={null}
        onSearch={nothing}
        onPick={nothing}
        onLink={nothing}
      />,
    );
    expect(html).toContain("desk");
    expect(html).toContain(t("machines.dialog.hubOutdated"));
    expect(html).toContain("laptop · Linux");
    expect(html).toContain(t("machines.dialog.silentHint"));
    expect(html).toContain(t("machines.dialog.link"));
    expect(
      html.match(/<button[^>]*disabled=""[^>]*><span class="machine-found-name">old/),
    ).not.toBe(null);
  });
});

describe("computers card", () => {
  it("keeps the row's actions in a menu", () => {
    const html = renderToStaticMarkup(
      <ul>
        <MachineRow
          machine={machine}
          now={Date.parse(T)}
          renaming={false}
          onRename={nothing}
          onStartRename={nothing}
          onEndRename={nothing}
          onReconnect={nothing}
          onRemove={nothing}
        />
      </ul>,
    );
    expect(html).toContain("не в мережі з");
    expect(html).toContain("версія 0.3.0");
    expect(html).toContain(`aria-label="${t("machines.actions", { name: "Мій ПК" })}"`);
    expect(html).not.toContain(`>${t("machines.remove")}<`);
  });

  it("words the reason of the address with its fix", () => {
    const problem = (reason: string, fix: string) =>
      remoteProblemView(new ApiError(409, "remote_unavailable", "x", undefined, { reason, fix }));
    expect(problem("https_disabled", "https://login.tailscale.com/x").fix?.kind).toBe("link");
    expect(problem("operator_required", "sudo tailscale set --operator=me").fix?.kind).toBe(
      "command",
    );
    expect(remoteProblemView(new ApiError(403, "local_only", "x")).text).toBe(
      t("remote.localOnly"),
    );
    expect(isLoopbackHost("127.0.0.1")).toBe(true);
    expect(isLoopbackHost("localhost")).toBe(true);
    expect(isLoopbackHost("mac.tail.ts.net")).toBe(false);
  });

  it("does not turn an address set by hand off", () => {
    const html = renderToStaticMarkup(
      <RemoteAccessView
        remote={{ origin: "https://mac:47843", managed: false }}
        turning={null}
        local
        problem={null}
        onChange={nothing}
      />,
    );
    expect(html).toContain('disabled=""');
    expect(html).toContain(t("remote.manual"));
    expect(html).toContain("https://mac:47843");
  });
});

describe("the request on the other hub", () => {
  const request = {
    requestId: "pr_1",
    name: "<img src=x>",
    code: "123456",
    createdAt: T,
    expiresAt: T,
  };
  const view = (armed: boolean) =>
    renderToStaticMarkup(
      <PairRequestView
        request={request}
        waiting={1}
        armed={armed}
        failed={false}
        titleId="t"
        onAnswer={nothing}
      />,
    );

  it("shows the name as text, the digits and two dead buttons at first", () => {
    const html = view(false);
    expect(html).toContain("<bdi>&lt;img src=x&gt;</bdi>");
    expect(html).toContain("123 456");
    expect(html.match(/disabled=""/g)).toHaveLength(2);
    expect(html).not.toContain("autofocus");
    expect(html.indexOf(t("pairRequest.decline"))).toBeLessThan(
      html.indexOf(`>${t("pairRequest.allow")}<`),
    );
    expect(view(true)).not.toContain('disabled=""');
  });

  it("swallows Enter on Allow", () => {
    const preventDefault = vi.fn();
    swallowEnter({ key: "Enter", preventDefault });
    swallowEnter({ key: " ", preventDefault });
    expect(preventDefault).toHaveBeenCalledTimes(1);
  });
});

describe("a pair request past its time", () => {
  const request = (id: string, expiresAt: string) => ({
    requestId: id,
    name: "desk",
    code: "482915",
    createdAt: T,
    expiresAt,
  });

  it("is hidden from its expiresAt on", () => {
    const items = [
      request("a", "2026-12-01T10:05:00.000Z"),
      request("b", "2026-12-01T10:06:00.000Z"),
    ];
    const at = Date.parse("2026-12-01T10:05:00.000Z");
    expect(liveRequests(items, at - 1)).toHaveLength(2);
    expect(liveRequests(items, at).map((r) => r.requestId)).toEqual(["b"]);
  });
});
