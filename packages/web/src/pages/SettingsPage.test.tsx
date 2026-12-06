import type { Device } from "@agent-hub/contract";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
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
    expect(deviceKindLabel(BASE)).toBe("desk");
    expect(deviceKindLabel({ ...BASE, origin: "remote", formFactor: "desktop" })).toBe("remote");
    expect(deviceKindLabel({ ...BASE, origin: "remote", formFactor: "phone" })).toBe("phone");
    expect(deviceKindLabel({ ...BASE, kind: "phone" })).toBe("phone");
  });

  it("shows each device's kind in the list", () => {
    const html = renderToStaticMarkup(
      <DevicesList
        devices={[
          BASE,
          { ...BASE, deviceId: "dev_2", name: "Pixel", current: false, kind: "phone" },
        ]}
        onRevoke={() => {}}
      />,
    );
    expect(html).toContain('data-kind="desk"');
    expect(html).toContain('data-kind="phone"');
    expect(html).toContain("Pixel");
    expect(html).toContain("this device");
  });
});

describe("pair buttons", () => {
  it("offers the remote pairing only when the core has a remoteOrigin", () => {
    const without = renderToStaticMarkup(
      <PairButtons remoteOrigin={null} onPair={() => {}} disabled={false} />,
    );
    expect(without).toContain("Pair a device");
    expect(without).not.toContain("Pair another device");
    const withRemote = renderToStaticMarkup(
      <PairButtons remoteOrigin="https://desk.ts.net" onPair={() => {}} disabled={false} />,
    );
    expect(withRemote).toContain("Pair a device");
    expect(withRemote).toContain("Pair another device");
    expect(withRemote).not.toContain("Phone");
    expect(withRemote).not.toContain("Computer");
  });
});
