/** FB-116: opening the hub of another computer, what is remembered, and the offline panel. */
import type { Machine } from "@agent-hub/contract";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { addStep, StartingThrough } from "../components/AddMachineDialog.tsx";
import { computerItems } from "../components/ComputersMenu.tsx";
import { MachineRow, mayAskGateway, ReachableRow, viaNames } from "../components/MachinesCard.tsx";
import { hubName, OfflineView } from "../components/OfflinePanel.tsx";
import { PairRequestView, RightsRequestView } from "../components/PairRequestDialog.tsx";
import { t } from "../i18n/uk.ts";
import { nextFromHash } from "../pages/PairPage.tsx";
import { DevicesList, deviceMenu } from "../pages/SettingsPage.tsx";
import { ASK_EVERY_MS, AWAY_AFTER_MS, coreAnswers, watchCore } from "./core-watch.ts";
import { openComputer, pathThere, safeTarget } from "./open.ts";
import { forgetComputers, readRemembered, rememberComputers } from "./remembered.ts";

const T = "2026-12-01T10:00:00.000Z";
const CORE = "core_01J00000000000000000000001";
const PAGE = "https://pc.example.ts.net:47843";

const machine = (extra: Partial<Machine> = {}): Machine => ({
  id: "pc",
  label: "Робочий комп’ютер",
  origin: PAGE,
  addedAt: T,
  link: "online",
  since: T,
  lastSeenAt: T,
  version: "0.11.0",
  os: "windows",
  coreId: CORE,
  pageOrigin: PAGE,
  features: ["core-gateway-1"],
  gateway: true,
  ...extra,
});

describe("the same place on another computer", () => {
  it("is its session when the open one is that computer's, without this hub's prefix", () => {
    expect(pathThere("/sessions/pc%3Ap.codex.abc", "pc", false)).toBe("/sessions/codex%3Aabc");
    expect(pathThere("/sessions/pc%3A1234/subagents/a", "pc", false)).toBe("/sessions/1234");
    expect(pathThere("/m/s/pc%3A1234", "pc", true)).toBe("/m/s/1234");
  });

  it("is the start page otherwise", () => {
    for (const path of ["/", "/settings", "/sessions/1234", "/sessions/wsl%3A1"]) {
      expect(pathThere(path, "pc", false)).toBe("/");
    }
    expect(pathThere("/m/settings", "pc", true)).toBe("/m/");
  });

  function deps(ask: () => Promise<string>) {
    const tab = { opener: {} as unknown, location: { replace: vi.fn() }, close: vi.fn() };
    return {
      tab,
      deps: { ask, newTab: vi.fn(() => tab as never), go: vi.fn() },
    };
  }

  it("opens a tab inside the click, cut from this page, then gives it the address", async () => {
    const made = deps(async () => `${PAGE}/pair#code=K7QM-2XRT&next=%2F`);
    const done = openComputer(machine(), "/", false, made.deps);
    // Before the core answered.
    expect(made.deps.newTab).toHaveBeenCalledOnce();
    expect(made.tab.opener).toBeNull();
    await done;
    expect(made.tab.location.replace).toHaveBeenCalledWith(`${PAGE}/pair#code=K7QM-2XRT&next=%2F`);
    expect(made.deps.go).not.toHaveBeenCalled();
  });

  it("goes there in place on the phone", async () => {
    const made = deps(async () => `${PAGE}/m/`);
    await openComputer(machine(), "/m/", true, made.deps);
    expect(made.deps.newTab).not.toHaveBeenCalled();
    expect(made.deps.go).toHaveBeenCalledWith(`${PAGE}/m/`);
  });

  it("opens the plain page when the core does not answer or answers another address", async () => {
    for (const ask of [
      async () => {
        throw new Error("down");
      },
      async () => "https://evil.example/pair#code=x",
      async () => "javascript:alert(1)",
    ]) {
      const made = deps(ask as never);
      await openComputer(machine(), "/", false, made.deps);
      expect(made.tab.location.replace).toHaveBeenCalledWith(`${PAGE}/`);
    }
    expect(safeTarget("data:text/html,x", PAGE)).toBeNull();
  });

  it("does nothing for an address that is not a page", async () => {
    for (const pageOrigin of [null, undefined, "javascript:alert(1)", "http://evil.example"]) {
      const made = deps(async () => `${PAGE}/`);
      await openComputer(machine({ pageOrigin }), "/", false, made.deps);
      expect(made.deps.newTab).not.toHaveBeenCalled();
      expect(made.deps.go).not.toHaveBeenCalled();
    }
  });

  it("reads only a path of this interface from the pairing link", () => {
    expect(nextFromHash("#code=A&next=%2Fsessions%2Fx")).toBe("/sessions/x");
    for (const next of ["%2F%2Fevil.example", "%2F%5Cevil", "https%3A%2F%2Fevil", "%2Fapi"]) {
      expect(nextFromHash(`#code=A&next=${next}`)).toBeNull();
    }
    expect(nextFromHash("#code=A")).toBeNull();
  });
});

describe("the menu of computers", () => {
  it("marks this computer and names each other one with its state", () => {
    const open = vi.fn();
    const items = computerItems(
      [machine(), machine({ id: "nas", label: "NAS", link: "offline", pageOrigin: null })],
      Date.parse(T),
      open,
    );
    expect(items.map((item) => [item.label, item.disabled])).toEqual([
      [t("computers.this"), true],
      [`Робочий комп’ютер · ${t("machines.online")}`, false],
      [`NAS · ${t("computers.noAddress")}`, true],
    ]);
  });
});

describe("remembered computers", () => {
  afterEach(() => vi.restoreAllMocks());
  const storage = () => {
    const kept = new Map<string, string>();
    return {
      kept,
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => void kept.set(key, value),
      removeItem: (key: string) => void kept.delete(key),
    };
  };

  it("keeps label, core id and page, and nothing else", () => {
    const store = storage();
    rememberComputers([machine()], store);
    expect(JSON.parse(store.kept.get("agent-hub.computers") ?? "")).toEqual([
      { coreId: CORE, label: "Робочий комп’ютер", pageOrigin: PAGE },
    ]);
  });

  it("keeps the known page of a computer that is away, and drops what is gone", () => {
    const store = storage();
    rememberComputers([machine()], store);
    rememberComputers([machine({ link: "offline", pageOrigin: null })], store);
    expect(readRemembered(store)).toHaveLength(1);
    rememberComputers([], store);
    expect(store.kept.size).toBe(0);
    rememberComputers([machine()], store);
    forgetComputers(store);
    expect(readRemembered(store)).toEqual([]);
  });

  it("takes no hostile address, from the list or from the storage", () => {
    const store = storage();
    rememberComputers([machine({ pageOrigin: "javascript:alert(1)" })], store);
    expect(readRemembered(store)).toEqual([]);
    for (const text of [
      "{",
      "{}",
      '[null, 1, {"coreId":"c","label":"x","pageOrigin":"javascript:alert(1)"}]',
    ]) {
      store.kept.set("agent-hub.computers", text);
      expect(readRemembered(store)).toEqual([]);
    }
  });

  it("survives blocked storage", () => {
    const blocked = () => {
      throw new Error("blocked");
    };
    const store = { getItem: blocked, setItem: blocked, removeItem: blocked };
    expect(() => rememberComputers([machine()], store)).not.toThrow();
    expect(() => forgetComputers(store)).not.toThrow();
    expect(readRemembered(store)).toEqual([]);
  });
});

describe("the core that does not answer", () => {
  afterEach(() => vi.useRealTimers());

  it("is asked only after a while, and the answer keeps being watched", async () => {
    vi.useFakeTimers();
    const heard: boolean[] = [];
    let answers = false;
    const ask = vi.fn(async () => answers);
    const stop = watchCore({ after: AWAY_AFTER_MS, onChange: (away) => heard.push(away), ask });
    await vi.advanceTimersByTimeAsync(AWAY_AFTER_MS - 1);
    expect(ask).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    answers = true;
    await vi.advanceTimersByTimeAsync(ASK_EVERY_MS);
    expect(heard).toEqual([true, false]);
    stop();
    await vi.advanceTimersByTimeAsync(ASK_EVERY_MS * 3);
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it("is away when the tunnel answers for it", async () => {
    expect(await coreAnswers(async () => new Response("", { status: 502 }))).toBe(false);
    expect(await coreAnswers(async () => new Response("{}"))).toBe(true);
  });

  it("offers the others as plain links, to the phone pages on a phone", () => {
    const computers = [{ coreId: CORE, label: "ПК", pageOrigin: PAGE }];
    const desk = renderToStaticMarkup(
      <OfflineView name="mac" computers={computers} phone={false} />,
    );
    expect(desk).toContain(t("offline.title", { name: "mac" }));
    expect(desk).toContain(`href="${PAGE}/"`);
    expect(desk).not.toContain("<button");
    expect(renderToStaticMarkup(<OfflineView name={null} computers={computers} phone />)).toContain(
      `href="${PAGE}/m/"`,
    );
    expect(hubName("mac.example.ts.net")).toBe("mac");
    expect(hubName("localhost")).toBeNull();
    expect(hubName("127.0.0.1")).toBeNull();
  });
});

describe("the computers card", () => {
  const row = (value: Machine, extra: Record<string, unknown> = {}) =>
    renderToStaticMarkup(
      <MachineRow
        machine={value}
        now={Date.parse(T)}
        renaming={false}
        onRename={() => {}}
        onStartRename={() => {}}
        onEndRename={() => {}}
        onReconnect={() => {}}
        onRemove={() => {}}
        onAskGateway={() => {}}
        {...extra}
      />,
    );

  it("says through whom a computer is reached, with no empty address line", () => {
    const far = machine({ id: "wsl", origin: "", via: ["pc"] });
    expect(viaNames(far, [machine()])).toBe("Робочий комп’ютер");
    const html = row(far, { via: viaNames(far, [machine()]) });
    expect(html).toContain(t("machines.via", { name: "Робочий комп’ютер" }));
    expect(html).not.toContain("machine-origin");
    expect(row(machine())).toContain("machine-origin");
    expect(viaNames(machine(), [])).toBeNull();
  });

  it("offers to ask for the road only where the hub knows it and has not given it", () => {
    expect(mayAskGateway(machine({ gateway: false }))).toBe(true);
    for (const value of [
      machine(),
      machine({ gateway: false, features: [] }),
      machine({ gateway: false, link: "offline" }),
      // A hub from before the new fields.
      machine({ gateway: undefined, features: undefined }),
    ]) {
      expect(mayAskGateway(value)).toBe(false);
    }
    expect(row(machine({ gateway: false }), { asked: true })).toContain(
      t("machines.gatewayAsked", { name: "Робочий комп’ютер" }),
    );
  });

  it("adds a computer known through another from the menu of its row", () => {
    const html = renderToStaticMarkup(
      <ReachableRow
        computer={{ coreId: CORE, label: "WSL", via: "pc", link: "online" }}
        via="ПК"
        now={Date.parse(T)}
        onAdd={() => {}}
      />,
    );
    expect(html).toContain(t("machines.via", { name: "ПК" }));
    expect(html).toContain(t("machines.online"));
    expect(html.match(/<button/g)).toHaveLength(1);
    expect(html).toContain('aria-haspopup="menu"');
  });

  it("finds a computer added through another by its core id", () => {
    const pairing = {
      pairingId: "mp_01J00000000000000000000000",
      origin: "",
      label: "WSL",
      code: "000001",
      state: "pending" as const,
      reason: null,
      expiresAt: T,
      via: "pc",
      coreId: CORE,
    };
    const other = machine({ id: "a", label: "A", origin: "", coreId: "core_x" });
    expect(addStep(pairing, [], [other])).toEqual({ kind: "choose" });
    expect(addStep(pairing, [], [other, machine({ label: "WSL", origin: "" })])).toEqual({
      kind: "done",
      name: "WSL",
    });
    const through = (error: string | null) =>
      renderToStaticMarkup(
        <StartingThrough busy={false} error={error} onRetry={() => {}} onClose={() => {}} />,
      );
    expect(through(null)).toContain(t("machines.dialog.starting"));
    expect(through("ні")).toContain(t("machines.dialog.retry"));
  });
});

describe("the rights of a paired hub", () => {
  const request = (rights: string[]) => ({ deviceId: "d", name: "Mac", rights, createdAt: T });
  const asks = (rights: string[]) =>
    renderToStaticMarkup(
      <RightsRequestView
        request={request(rights) as never}
        armed={false}
        failed={false}
        titleId="t"
        onAnswer={() => {}}
      />,
    );

  it("are named one sentence each, only the ones asked", () => {
    expect(asks(["gateway"])).toContain(t("rightsRequest.gateway"));
    expect(asks(["gateway"])).not.toContain(t("rightsRequest.projects"));
    expect(asks(["projects"])).not.toContain(t("rightsRequest.gateway"));
    const both = asks(["projects", "gateway"]);
    expect(both).toContain(t("rightsRequest.titleMany"));
    expect(both).toContain(t("rightsRequest.projects"));
    expect(both).toContain(t("rightsRequest.gateway"));
  });

  it("are named in the pairing question too", () => {
    const pair = (rights?: string[]) =>
      renderToStaticMarkup(
        <PairRequestView
          request={
            {
              requestId: "pr",
              name: "Mac",
              code: "123456",
              createdAt: T,
              expiresAt: T,
              ...(rights ? { rights } : {}),
            } as never
          }
          waiting={0}
          armed={false}
          failed={false}
          titleId="t"
          onAnswer={() => {}}
        />,
      );
    expect(pair(["projects", "gateway"])).toContain(t("pairRequest.whatGateway"));
    expect(pair(["projects"])).not.toContain(t("pairRequest.whatGateway"));
    expect(pair()).not.toContain(t("pairRequest.whatGateway"));
  });

  it("are shown in the list, each taken back on its own", () => {
    const device = {
      deviceId: "d",
      name: "Mac",
      createdAt: T,
      lastSeenAt: null,
      current: false,
      role: "core" as const,
      rights: ["projects", "gateway"],
    };
    const html = renderToStaticMarkup(
      <DevicesList devices={[device]} onRevoke={() => {}} onTakeRight={() => {}} />,
    );
    expect(html).toContain(t("settings.rights.projects"));
    expect(html).toContain(t("settings.rights.gateway"));
    const taken = vi.fn();
    const menu = deviceMenu(device, () => {}, taken);
    expect(menu.map((item) => item.label)).toEqual([
      t("settings.rights.takeProjects"),
      t("settings.rights.takeGateway"),
      t("settings.revoke"),
    ]);
    menu[1]?.onClick?.({} as never);
    expect(taken).toHaveBeenCalledWith(device, "gateway");
  });
});
