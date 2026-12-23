import type { UpdateStatus } from "@agent-hub/contract";
import { describe, expect, it } from "vitest";
import { formatDateTime } from "../i18n/format.ts";
import { reasonText, updateErrorText, updateView } from "./update-model.ts";

const AT = "2026-12-21T10:00:00.000Z";
const OFFER = {
  version: "0.9.0",
  createdAt: AT,
  notes: "Нове: <b>теги</b> як текст",
  settingsChanged: false,
  settingsPlan: null,
};

function status(extra: Partial<UpdateStatus>): UpdateStatus {
  return {
    state: "current",
    version: "0.8.0",
    checkedAt: AT,
    offer: null,
    reason: null,
    failedVersion: null,
    previous: null,
    ...extra,
  };
}

const view = (extra: Partial<UpdateStatus>) =>
  updateView({ status: status(extra), support: "yes" }) as NonNullable<
    ReturnType<typeof updateView>
  >;

describe("updateView: a ready version and the automatic install", () => {
  const line = (extra: Partial<UpdateStatus>) =>
    view({ state: "ready", offer: OFFER, ...extra }).line;

  it("says what the switch does with it", () => {
    expect(line({})).toBe("Доступна нова версія 0.9.0.");
    expect(line({ autoInstall: false })).toBe("Доступна нова версія 0.9.0.");
    expect(line({ autoInstall: true })).toBe(
      "Версія 0.9.0 встановиться сама, щойно хаб буде вільний.",
    );
    expect(
      line({
        autoInstall: true,
        offer: { ...OFFER, settingsChanged: true, settingsPlan: "plan" },
      }),
    ).toContain("лише після натискання кнопки");
    expect(line({ autoInstall: true, autoBlocked: true })).toContain("Сама вона не встановиться");
  });

  it("keeps the install button while the switch is on", () => {
    const v = view({ state: "ready", offer: OFFER, autoInstall: true });
    expect(v.button).toEqual({ kind: "install", version: "0.9.0" });
  });
});

describe("updateView: one line per state", () => {
  it("shows nothing before the first answer and one quiet line for an old core", () => {
    expect(updateView({ status: null, support: "unknown" })).toBeNull();
    const old = updateView({ status: null, support: "no" });
    expect(old?.line).toBe("Цей хаб запущено з теки розробника, тому його оновлюють вручну.");
    expect(old?.button).toBeNull();
  });

  it("off: the same quiet line, no button, no time", () => {
    const v = view({ state: "off" });
    expect(v.line).toContain("вручну");
    expect(v.button).toBeNull();
    expect(v.lastCheck).toBeNull();
  });

  it("unknown: asks to check", () => {
    const v = view({ state: "unknown", checkedAt: null });
    expect(v.line).toBe("Оновлення ще не перевіряли.");
    expect(v.button).toEqual({ kind: "check" });
  });

  it("current: up to date, the time of the check, the check button", () => {
    const v = view({ state: "current" });
    expect(v.line).toBe("Це остання версія.");
    expect(v.lastCheck).toBe(`Остання перевірка: ${formatDateTime(AT)}`);
    expect(v.button).toEqual({ kind: "check" });
  });

  it("cannot_check never reads as up to date and says why", () => {
    const v = view({ state: "cannot_check", reason: "network" });
    expect(v.line).toBe(
      "Не вдалося перевірити оновлення: немає зв’язку із сервером оновлень. Це не означає, що версія остання.",
    );
    expect(v.line).not.toContain("остання версія.");
    expect(v.tone).toBe("warn");
    expect(view({ state: "cannot_check" }).line).toContain("Не вдалося перевірити оновлення.");
  });

  it("checking and downloading: a line, no button", () => {
    expect(view({ state: "checking" }).button).toBeNull();
    const d = view({ state: "downloading", offer: OFFER });
    expect(d.line).toBe("Завантажую версію 0.9.0…");
    expect(d.button).toBeNull();
    expect(view({ state: "downloading" }).line).toBe("Завантажую нову версію…");
  });

  it("ready: the version, one install button, the notes as text", () => {
    const v = view({ state: "ready", offer: OFFER });
    expect(v.line).toBe("Доступна нова версія 0.9.0.");
    expect(v.button).toEqual({ kind: "install", version: "0.9.0" });
    expect(v.notes).toEqual({ version: "0.9.0", text: OFFER.notes });
    expect(v.settingsPlan).toBeNull();
  });

  it("ready with changed settings carries the plan for the question", () => {
    const v = view({
      state: "ready",
      offer: { ...OFFER, settingsChanged: true, settingsPlan: "hooks: +1" },
    });
    expect(v.settingsPlan).toEqual({ plan: "hooks: +1" });
    expect(v.button?.kind).toBe("install");
  });

  it("waiting says what it waits for", () => {
    expect(view({ state: "waiting", reason: "approval" }).line).toContain("запит агента");
    expect(view({ state: "waiting", reason: "launch" }).line).toContain("запуск сесії");
    expect(view({ state: "waiting", reason: "other" }).line).toContain("хаб буде вільний");
    expect(view({ state: "waiting", reason: "approval" }).button).toBeNull();
  });

  it("installing: agents go on, the page reconnects, no button", () => {
    const v = view({ state: "installing", offer: OFFER });
    expect(v.line).toBe(
      "Встановлюю 0.9.0. Агенти, що працюють, продовжують роботу, а сторінка підключиться сама.",
    );
    expect(v.button).toBeNull();
  });

  it("failed: the current version works; a check can be asked", () => {
    const v = view({ state: "failed", reason: "space" });
    expect(v.line).toBe("Оновлення не вдалося: не вистачає місця на диску. Поточна версія працює.");
    expect(v.button).toEqual({ kind: "check" });
  });

  it("rolled_back: the new version did not start, the old works, the reason in words", () => {
    const v = view({ state: "rolled_back", failedVersion: "0.9.0", reason: "migration" });
    expect(v.line).toBe(
      "Версія 0.9.0 не запустилася, тому працює попередня, 0.8.0. Причина: нова версія не змогла відкрити дані хаба.",
    );
    expect(v.tone).toBe("warn");
    expect(view({ state: "rolled_back" }).line).toBe(
      "Нова версія не запустилася, тому працює попередня, 0.8.0.",
    );
  });

  it("an unknown state of a newer core never reads as up to date: only a way to look again", () => {
    const v = view({
      state: "weird" as UpdateStatus["state"],
      checkedAt: "2026-12-20T10:00:00.000Z",
    });
    expect(v.line).toBe("");
    expect(v.line).not.toContain("остання");
    expect(v.lastCheck).toBeNull();
    expect(v.button).toEqual({ kind: "check" });
  });

  it("a settings change with no list of changes cannot be installed: check again", () => {
    const v = view({
      state: "ready",
      offer: { ...OFFER, settingsChanged: true, settingsPlan: null },
    });
    expect(v.button).toEqual({ kind: "check" });
    expect(v.settingsPlan).toBeNull();
    expect(v.line).toContain("перелік змін скласти не вдалося");
  });
});

describe("reasons and errors", () => {
  it.each([
    ["network", "немає зв’язку"],
    ["not_found", "не віддав файли"],
    ["signature", "підпис"],
    ["hash", "пошкоджений"],
    ["space", "місця"],
    ["unpack", "розпакувати"],
    ["migration", "дані хаба"],
    ["start", "не запустилася"],
    ["return", "agent-hub update"],
  ])("%s has words", (code, part) => {
    expect(reasonText(code)).toContain(part);
  });

  it("shows an unknown reason code as it is", () => {
    expect(reasonText("zzz")).toBe("невідома причина (zzz)");
    expect(updateErrorText("update_busy")).toBe("Оновлення вже виконується.");
    expect(updateErrorText("boom")).toBe("Не вдалося виконати дію (boom).");
  });
});

describe("the way back", () => {
  const previous = { version: "0.7.0", losesData: true, settingsChanged: true };
  it("is offered with what is lost, and not while something runs", () => {
    expect(view({ state: "current", previous }).rollback).toEqual({
      version: "0.7.0",
      losesData: true,
      settingsChanged: true,
    });
    expect(view({ state: "installing", previous }).rollback).toBeNull();
    expect(view({ state: "waiting", reason: "launch", previous }).rollback).toBeNull();
    expect(view({ state: "off", previous }).rollback).toBeNull();
    expect(view({ state: "current" }).rollback).toBeNull();
  });
});

describe("updateView: the device list after a return (FB-107)", () => {
  it("asks to look through the devices only when the core says so", () => {
    expect(view({ state: "rolled_back" }).checkDevices).toBeNull();
    expect(view({ state: "rolled_back", devicesUnchecked: true }).checkDevices).toContain(
      "«Пристрої»",
    );
    expect(view({ state: "current", devicesUnchecked: true }).checkDevices).not.toBeNull();
  });
});
