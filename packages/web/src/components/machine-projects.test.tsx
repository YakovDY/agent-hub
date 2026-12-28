/** FB-104: the computer of a new project, the request for the right and taking it back. */
import { CORE_PROJECTS_FEATURE, type Device, type Machine } from "@agent-hub/contract";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client.ts";
import { t } from "../i18n/uk.ts";
import { RegisterForm } from "../pages/ProjectsSettings.tsx";
import { DevicesList, deviceMenu } from "../pages/SettingsPage.tsx";
import { machinesStore, PairRequestsStore } from "../state/machines.ts";
import { ComputerPicker, computerBlockedText } from "./ComputerPicker.tsx";
import { classifyFailure } from "./folder-browser-state.ts";
import { PairRequestView, RightsRequestView } from "./PairRequestDialog.tsx";
import { rightFrom } from "./use-project-right.ts";

vi.mock("../app-state.ts", () => ({
  useRoster: () => ({ coreOs: "macos", epoch: "ep", providers: null }),
  useSession: () => ({ status: "ready" }),
}));
afterEach(() => vi.restoreAllMocks());

const T = "2026-12-22T10:00:00.000Z";
const NOW = Date.parse(T) + 60 * 60_000;
const LONG = "A computer with a very long name that must stay whole";

const machine = (id: string, extra: Partial<Machine> = {}): Machine => ({
  id,
  label: id,
  origin: "https://x.example.ts.net:47843",
  addedAt: T,
  link: "online",
  since: T,
  lastSeenAt: T,
  version: "0.3.1",
  os: "windows",
  features: [CORE_PROJECTS_FEATURE],
  ...extra,
});

const withMachines = (items: Machine[]) =>
  vi
    .spyOn(machinesStore, "getState")
    .mockReturnValue({ support: "yes", items, pairings: [], reachable: [], failed: false });

describe("the computer picker", () => {
  it("is not shown while no other computer is paired", () => {
    withMachines([]);
    const html = renderToStaticMarkup(<RegisterForm shapes={false} />);
    expect(html).not.toContain(t("projects.computer"));
    expect(html).not.toContain('type="radio"');
  });

  it("puts this computer first and selected, with names in full", () => {
    withMachines([machine("pc", { label: LONG }), machine("wsl")]);
    const html = renderToStaticMarkup(<RegisterForm shapes={false} />);
    expect(html.indexOf(t("projects.thisComputer"))).toBeLessThan(html.indexOf(LONG));
    expect(html.match(/type="radio"[^>]*checked/g)).toHaveLength(1);
    expect(html.indexOf("checked")).toBeLessThan(html.indexOf(LONG));
  });

  it("lists a computer that cannot be used as disabled, with its reason", () => {
    expect(computerBlockedText(machine("pc"), NOW)).toBeNull();
    // An older hub that does not say what it can do is found out when asked.
    expect(computerBlockedText(machine("pc", { features: undefined }), NOW)).toBeNull();
    const old = t("machines.state.outdated", { name: "pc" });
    expect(computerBlockedText(machine("pc", { features: [] }), NOW)).toBe(old);
    expect(computerBlockedText(machine("pc", { link: "outdated" }), NOW)).toBe(old);
    expect(computerBlockedText(machine("pc", { link: "offline" }), NOW)).toMatch(/^не в мережі з /);
    expect(computerBlockedText(machine("pc", { link: "connecting" }), Date.parse(T))).toBe(
      t("machines.connecting"),
    );
    expect(computerBlockedText(machine("pc", { link: "unpaired" }), NOW)).toBe(
      t("machines.state.unpaired"),
    );
    const html = renderToStaticMarkup(
      <ComputerPicker
        machines={[machine("pc", { link: "unpaired" })]}
        value={null}
        now={NOW}
        onChange={() => {}}
      />,
    );
    expect(html).toContain("disabled");
    expect(html).toContain(t("machines.state.unpaired"));
  });

  it("offers to ask again once the question there was refused or ran out", () => {
    const refusal = (details?: Record<string, unknown>) =>
      new ApiError(403, "right_missing", "No.", undefined, details);
    expect(rightFrom(refusal({ pending: true }))).toBe("asked");
    expect(rightFrom(refusal({ pending: false }))).toBe("missing");
    expect(rightFrom(refusal())).toBe("missing");
    expect(rightFrom(new ApiError(502, "machine_unreachable", "No."))).toBeNull();
    expect(rightFrom(new Error("no"))).toBeNull();
  });

  it("tells the failures of browsing another computer apart", () => {
    const of = (status: number, code: string) => classifyFailure(new ApiError(status, code, ""));
    expect(of(403, "right_missing")).toBe("noRight");
    expect(of(502, "machine_unreachable")).toBe("away");
    expect(of(409, "machine_outdated")).toBe("outdated");
    expect(of(404, "machine_not_found")).toBe("generic");
  });
});

const request = {
  requestId: "pr_01ARZ3NDEKTSV4RRFFQ69G5FAV",
  name: "Mac",
  code: "482915",
  createdAt: T,
  expiresAt: T,
};
const rights = {
  deviceId: "dev_1",
  name: "Mac",
  rights: ["projects" as const],
  createdAt: T,
  expiresAt: T,
};

describe("the dialogs name the right", () => {
  const pair = (extra: object) =>
    renderToStaticMarkup(
      <PairRequestView
        request={{ ...request, ...extra }}
        waiting={0}
        armed={false}
        failed={false}
        titleId="t"
        onAnswer={() => {}}
      />,
    );

  it("names it with a pairing only when it was asked for", () => {
    expect(pair({})).toContain(t("pairRequest.what"));
    expect(pair({})).not.toContain("додаватиме проєкти");
    expect(pair({ rights: ["projects"] })).toContain(t("pairRequest.whatProjects"));
  });

  it("asks a paired hub's question with dead buttons until armed", () => {
    const html = renderToStaticMarkup(
      <RightsRequestView
        request={rights}
        armed={false}
        failed={false}
        titleId="t"
        onAnswer={() => {}}
      />,
    );
    expect(html).toContain("просить дозвіл");
    expect(html.match(/<button[^>]*disabled/g)).toHaveLength(2);
  });

  it("sends back exactly the rights the pairing dialog showed", async () => {
    const commands: Array<Record<string, unknown>> = [];
    vi.stubGlobal("fetch", async (_url: string, init: { body?: string }) => {
      if (init.body === undefined) {
        return Response.json({ items: [{ ...request, rights: ["projects"] }] });
      }
      const body = JSON.parse(init.body) as Record<string, unknown>;
      commands.push(body);
      return Response.json({
        commandId: body.commandId,
        status: "accepted",
        result: { deviceId: null },
      });
    });
    const store = new PairRequestsStore();
    store.start({
      authed: (call) => call("token"),
      socket: { onEvent: () => () => {}, onControl: () => () => {} },
    });
    await store.load();
    await store.answer(request.requestId, true);
    expect(commands).toMatchObject([{ accept: true, rights: ["projects"] }]);
    store.stop();
    vi.unstubAllGlobals();
  });
});

describe("taking the right back", () => {
  const device: Device = {
    deviceId: "dev_1",
    name: LONG,
    createdAt: T,
    lastSeenAt: null,
    current: false,
    role: "core",
    rights: ["projects"],
  };
  const render = (devices: Device[]) =>
    renderToStaticMarkup(
      <DevicesList devices={devices} onRevoke={() => {}} onTakeRight={() => {}} />,
    );

  it("is in the row menu of a hub that has it, with no new button in the list", () => {
    const html = render([device]);
    expect(html).toContain(t("settings.rights.projects"));
    expect(html).toContain('aria-haspopup="menu"');
    expect(html.match(/<button/g)).toHaveLength(1);
    expect(
      deviceMenu(
        device,
        () => {},
        () => {},
      ).map((item) => item.label),
    ).toEqual([t("settings.rights.takeProjects"), t("settings.revoke")]);
  });

  it("leaves every other row as it was", () => {
    const html = render([{ ...device, rights: undefined }]);
    expect(html).not.toContain("aria-haspopup");
    expect(html).not.toContain(t("settings.rights.projects"));
  });
});
