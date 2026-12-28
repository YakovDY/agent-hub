/** FB-126: the field "Ім'я пристрою". */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const roster = { deviceName: null as string | null, deviceNameCustom: false };
vi.mock("../app-state.ts", () => ({ useRoster: () => roster }));
vi.mock("../auth/session.ts", () => ({ session: {} }));

import { DeviceNameCard } from "./DeviceNameCard.tsx";

const html = () => renderToStaticMarkup(<DeviceNameCard />);

describe("DeviceNameCard", () => {
  it("is not shown for an older core", () => {
    expect(html()).toBe("");
  });

  it("shows the system name as the placeholder and the user's one as the value", () => {
    Object.assign(roster, { deviceName: "host", deviceNameCustom: false });
    expect(html()).toContain('placeholder="host"');
    expect(html()).toContain('value=""');
    Object.assign(roster, { deviceName: "Study", deviceNameCustom: true });
    expect(html()).toContain('value="Study"');
  });
});
