/** FB-83 R8: doctor's rows about other computers. */
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AdminStatus } from "@agent-hub/contract";
import type { WinAcl } from "@agent-hub/platform/acl";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { machineChecks } from "../src/doctor/machines.ts";

type Machine = NonNullable<AdminStatus["machines"]>[number];

const machine = (id: string, extra: Partial<Machine> = {}): Machine => ({
  id,
  link: "online",
  since: "2026-12-22T10:00:00.000Z",
  version: "0.5.0",
  missing: [],
  ...extra,
});
const acl = { inspect: () => ({ ok: true, protectedDacl: true }) } as unknown as WinAcl;

describe.skipIf(process.platform === "win32")("doctor: other computers", () => {
  let dir: string;
  const rows = (...list: Machine[]) => {
    for (const one of list) {
      writeFileSync(join(dir, "machines", `${one.id}.json`), "{}", { mode: 0o600 });
    }
    return machineChecks(list, dir, "darwin", acl);
  };
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ah-doc-"));
    mkdirSync(join(dir, "machines"), { mode: 0o700 });
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("adds nothing without computers", () => {
    expect(machineChecks(undefined, dir, "darwin", acl)).toEqual([]);
  });

  it("gives a row per computer and never fails", () => {
    const got = rows(
      machine("pc"),
      machine("old", { missing: ["core-bytes-1"] }),
      machine("away", { link: "offline", missing: ["core-bytes-1"] }),
      machine("older", { link: "outdated" }),
      machine("newer", { link: "main_outdated" }),
      machine("gone", { link: "unpaired", version: null }),
    );
    expect(got.map((check) => [check.id, check.status])).toEqual([
      ["machine.pc", "pass"],
      ["machine.old", "warn"],
      ["machine.away", "skip"],
      ["machine.older", "warn"],
      ["machine.newer", "warn"],
      ["machine.gone", "warn"],
    ]);
    expect(got[1]?.details[0]).toContain("send it files or open its files");
  });

  it("says the road in use, and warns when nothing leads to a computer", () => {
    const [direct, through, away, lost] = rows(
      machine("pc", { via: [] }),
      machine("wsl", { via: ["pc"] }),
      machine("far", { link: "offline", via: ["pc"] }),
      machine("cut", { link: "offline", noRoad: true }),
    );
    expect(direct?.details).toContain("road: direct");
    expect(through?.details).toContain("road: through pc");
    expect(away?.status).toBe("skip");
    expect(away?.details.join()).not.toContain("road");
    expect(lost?.status).toBe("warn");
    expect(lost?.details.join()).toContain("no linked computer gives a road");
    expect(rows(machine("old"))[0]?.details).toEqual(["online, hub 0.5.0"]);
  });

  it("warns about a key file others can read, also for a computer that is away", () => {
    rows(machine("pc"));
    chmodSync(join(dir, "machines", "pc.json"), 0o644);
    const [check] = machineChecks([machine("pc", { link: "offline" })], dir, "darwin", acl);
    expect(check?.status).toBe("warn");
    expect(check?.details.join()).toContain("open to others");
  });
});
