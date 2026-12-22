import type { Device } from "@agent-hub/contract";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { t } from "../i18n/uk.ts";
import { DevicesList, deviceKindLabel, PairButtons } from "./SettingsPage.tsx";

const BASE: Device = {
  deviceId: "dev_1",
  name: "Mac sidebar",
  createdAt: "2026-12-01T10:00:00.000Z",
  lastSeenAt: null,
  current: true,
};

describe("device kinds", () => {
  it("labels desk, remote and phone, and treats a device without kind as desk", () => {
    expect(deviceKindLabel(BASE)).toBe(t("settings.kind.desk"));
    expect(deviceKindLabel({ ...BASE, origin: "remote", formFactor: "desktop" })).toBe(
      t("settings.kind.remote"),
    );
    expect(deviceKindLabel({ ...BASE, origin: "remote", formFactor: "phone" })).toBe(
      t("settings.kind.phone"),
    );
    expect(deviceKindLabel({ ...BASE, kind: "phone" })).toBe(t("settings.kind.phone"));
  });

  it("shows each device's kind in the list", () => {
    const html = renderToStaticMarkup(
      <DevicesList
        devices={[
          BASE,
          { ...BASE, deviceId: "dev_2", name: "Pixel", current: false, kind: "phone" },
        ]}
        onRevoke={() => {}}
        onTakeRights={() => {}}
      />,
    );
    expect(html).toContain('data-kind="desk"');
    expect(html).toContain('data-kind="phone"');
    expect(html).toContain("Pixel");
    expect(html).toContain(t("settings.thisDevice"));
  });
});

describe("pair buttons", () => {
  it("offers the remote pairing only when the core has a remoteOrigin", () => {
    const without = renderToStaticMarkup(
      <PairButtons remoteOrigin={null} onPair={() => {}} disabled={false} />,
    );
    expect(without).toContain(t("settings.pairDevice"));
    expect(without).not.toContain(t("settings.pairAnother"));
    const withRemote = renderToStaticMarkup(
      <PairButtons remoteOrigin="https://desk.ts.net" onPair={() => {}} disabled={false} />,
    );
    expect(withRemote).toContain(t("settings.pairDevice"));
    expect(withRemote).toContain(t("settings.pairAnother"));
    expect(withRemote).not.toContain("Телефон");
    expect(withRemote).not.toContain("Комп’ютер");
  });
});
