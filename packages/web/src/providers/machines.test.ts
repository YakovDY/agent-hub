import type { AttentionSummary, Project, ProviderMachine } from "@agent-hub/contract";
import { describe, expect, it } from "vitest";
import { t } from "../i18n/uk.ts";
import { BARE_INFO, FULL_INFO } from "../testing/provider-fixtures.ts";
import { agentNameShown, effectiveProviders } from "./capabilities.ts";
import {
  blockedText,
  countedAttention,
  machineById,
  machineStateText,
  projectMachine,
  projectTitle,
  projectTitleById,
  providersForProject,
  requestBlockedBy,
} from "./machines.ts";

const NOW = new Date(2026, 11, 22, 15, 0).getTime();
const at = (msAgo: number) => new Date(NOW - msAgo).toISOString();
const status = (link: ProviderMachine["link"], since = at(120_000)): ProviderMachine => ({
  label: "ПК",
  link,
  since,
  lastSeenAt: since,
  version: "0.3.0",
  os: "windows",
});
const providersWith = (link: ProviderMachine["link"]) =>
  effectiveProviders([
    FULL_INFO,
    { ...BARE_INFO, id: "pc", name: "Remote", machine: status(link) },
  ]);
const projects = [{ projectId: "prj_A" }, { projectId: "prj_B", provider: "pc" }] as Project[];

describe("link states (FB-83)", () => {
  it("says nothing while online or for a loss under 30 s", () => {
    expect(machineStateText(status("online"), NOW)).toBeNull();
    expect(machineStateText(status("connecting", at(29_000)), NOW)).toBeNull();
    expect(machineStateText(null, NOW)).toBeNull();
  });

  it("words the other states", () => {
    expect(machineStateText(status("connecting", at(31_000)), NOW)).toBe(
      t("machines.state.offline", { time: "14:59" }),
    );
    expect(machineStateText(status("offline"), NOW)).toBe("не в мережі з 14:58");
    expect(machineStateText(status("outdated"), NOW)).toBe("оновіть хаб на «ПК»");
    expect(machineStateText(status("main_outdated"), NOW)).toBe("оновіть хаб тут");
    expect(machineStateText(status("unpaired"), NOW)).toBe("доступ відкликано");
  });

  it("adds the date to a loss of another day", () => {
    expect(machineStateText(status("offline", at(48 * 3_600_000)), NOW)).toMatch(
      /^не в мережі з 20 груд\./,
    );
  });
});

describe("projects and requests of a computer", () => {
  it("names the owner only for a computer's project", () => {
    const providers = providersWith("online");
    expect(projectMachine(providers, projects[0])).toBeNull();
    expect(projectMachine(providers, projects[1])?.label).toBe("ПК");
  });

  it("serves each project from its own side", () => {
    const providers = providersWith("online");
    expect(providersForProject(providers, projects[0]).map((p) => p.id)).toEqual(["alpha"]);
    expect(providersForProject(providers, projects[1]).map((p) => p.id)).toEqual(["pc"]);
    const local = effectiveProviders([FULL_INFO]);
    expect(providersForProject(local, projects[0])).toBe(local);
  });

  it("does not count a request the unreachable computer keeps", () => {
    const request = (projectId: string, answerable: boolean) =>
      ({ projectId, answerable }) as AttentionSummary;
    const items = [request("prj_A", false), request("prj_B", false), request("prj_B", true)];
    expect(countedAttention(items, projects, providersWith("offline"))).toEqual([items[0]]);
    expect(countedAttention(items, projects, providersWith("online"))).toHaveLength(3);
    expect(requestBlockedBy(providersWith("offline"), projects, items[0] as never)).toBeNull();
    const coded = { ...request("prj_B", false), answerAtCode: "machine_offline" };
    expect(requestBlockedBy(providersWith("online"), projects, coded)?.label).toBe("ПК");
  });

  it("blocks by the link alone, whichever of the two events comes first", () => {
    const stillAnswerable = { projectId: "prj_B", answerable: true } as AttentionSummary;
    for (const link of ["offline", "unpaired", "outdated", "main_outdated"] as const) {
      expect(requestBlockedBy(providersWith(link), projects, stillAnswerable)?.label).toBe("ПК");
      expect(countedAttention([stillAnswerable], projects, providersWith(link))).toEqual([]);
    }
    // A short loss changes nothing: neither the badge nor the buttons blink.
    const elsewhere = { projectId: "prj_B", answerable: false } as AttentionSummary;
    expect(requestBlockedBy(providersWith("connecting"), projects, elsewhere)).toBeNull();
    expect(requestBlockedBy(providersWith("connecting"), projects, stillAnswerable)).toBeNull();
  });

  it("words a computer whose provider is already gone", () => {
    const gone = machineById(effectiveProviders([FULL_INFO]), "pc");
    expect(blockedText(gone)).toBe("«інший комп’ютер» не в мережі");
    expect(projectTitle({ name: "Shop" }, gone)).toBe("Shop");
    expect(projectTitle({ name: "Shop" }, machineById(providersWith("online"), "pc"))).toBe(
      "Shop · ПК",
    );
    const projects = [{ projectId: "p", name: "Shop", provider: "pc" }];
    const online = providersWith("online");
    expect(projectTitleById(projects, online, "p")).toBe(
      projectTitle({ name: "Shop" }, machineById(online, "pc")),
    );
    expect(projectTitleById(projects, online, "gone")).toBeNull();
  });

  it("never counts a computer as one more agent", () => {
    const providers = providersWith("online");
    expect(agentNameShown(providers, providers[0] as never)).toBeUndefined();
    expect(agentNameShown(providers, providers[1] as never)).toBeUndefined();
  });
});
