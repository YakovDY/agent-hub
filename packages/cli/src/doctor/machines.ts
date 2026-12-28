/**
 * FB-83 R8: one row per other computer this hub shows (`AdminStatus.machines`), and whether the
 * file with the key for it is private. Never a failure: a computer that sleeps is normal. A row
 * names the computer by the local name of its entry, never by address.
 */
import { statSync } from "node:fs";
import { join } from "node:path";
import {
  type AdminStatus,
  CORE_BYTES_FEATURE,
  CORE_CONTROL_FEATURE,
  CORE_PROJECTS_FEATURE,
} from "@agent-hub/contract";
import type { WinAcl } from "@agent-hub/platform/acl";
import type { Check } from "./report.ts";

type Machine = NonNullable<AdminStatus["machines"]>[number];

/** What the user cannot do from here while that hub lacks a feature. */
const WITHOUT: Readonly<Record<string, string>> = {
  [CORE_CONTROL_FEATURE]: "start agents there or write to them",
  [CORE_PROJECTS_FEATURE]: "add its projects",
  [CORE_BYTES_FEATURE]: "send it files or open its files",
};

/** Null when only this user can read the folder and the key file; else what is wrong. */
function exposed(stateDir: string, id: string, os: NodeJS.Platform, acl: WinAcl): string | null {
  const dir = join(stateDir, "machines");
  try {
    for (const path of [dir, join(dir, `${id}.json`)]) {
      if (os === "win32") {
        const verdict = acl.inspect(path);
        if (!verdict.ok && verdict.reason === "open") {
          return "the key file for it is open to others; fix: connect the computer again";
        }
      } else if ((statSync(path).mode & 0o077) !== 0) {
        return "the key file for it is open to others; fix: chmod 700 on the machines folder, 600 on its files";
      }
    }
  } catch {
    return "the key file for it cannot be checked";
  }
  return null;
}

function linkRow(machine: Machine): Pick<Check, "status" | "details"> {
  const since = `since ${machine.since}`;
  const version = machine.version === null ? "version not known" : `hub ${machine.version}`;
  switch (machine.link) {
    case "online": {
      if (machine.missing.length === 0) return { status: "pass", details: [`online, ${version}`] };
      const lacking = machine.missing.map((feature) => WITHOUT[feature] ?? feature);
      return {
        status: "warn",
        details: [
          `online, ${version}, but from here you cannot ${lacking.join("; ")}; fix: update the hub on that computer`,
        ],
      };
    }
    case "offline":
    case "connecting":
      return {
        status: "skip",
        details: [`not reachable ${since}; asleep or switched off is normal`],
      };
    case "outdated":
      return {
        status: "warn",
        details: [
          `its hub is too old to be shown here (${version}); fix: update the hub on that computer`,
        ],
      };
    case "main_outdated":
      return {
        status: "warn",
        details: ["it needs a newer hub on this computer; fix: agent-hub update"],
      };
    case "unpaired":
      return {
        status: "warn",
        details: [
          "it no longer accepts this hub; fix: remove the computer and connect it again (Settings, Computers)",
        ],
      };
  }
}

/** FB-116: the road in use, and a computer that nothing leads to. */
function roadRow(machine: Machine, row: Pick<Check, "status" | "details">) {
  if (machine.noRoad) {
    return {
      status: "warn" as const,
      details: [
        ...row.details,
        "it has no address of its own and no linked computer gives a road to it; fix: on the computer it was added through, allow this hub the road, and update that hub",
      ],
    };
  }
  if (machine.link !== "online" || machine.via === undefined) return row;
  const road = machine.via.length === 0 ? "direct" : `through ${machine.via.join(", then ")}`;
  return { status: row.status, details: [...row.details, `road: ${road}`] };
}

export function machineChecks(
  machines: AdminStatus["machines"],
  stateDir: string,
  os: NodeJS.Platform,
  acl: WinAcl,
): Check[] {
  return (machines ?? []).map((machine) => {
    const row = roadRow(machine, linkRow(machine));
    const open = exposed(stateDir, machine.id, os, acl);
    return {
      id: `machine.${machine.id}`,
      title: "Another computer",
      status: open === null ? row.status : "warn",
      details: open === null ? row.details : [...row.details, open],
    };
  });
}
