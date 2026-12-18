import { describe, expect, it, vi } from "vitest";
import {
  type AclRunner,
  createWinAcl,
  foreignTrustees,
  grantArgs,
  parseSddl,
  parseUserSid,
  SID_ADMINISTRATORS,
  SID_SYSTEM,
} from "./acl.ts";

const SID = "S-1-5-21-1004336348-1177238915-682003330-1001";
const ENV = { SystemRoot: "D:\\Win" };

/**
 * Samples. `whoami /user /fo csv /nh` and `(Get-Acl).Sddl` are written from knowledge of the
 * formats (docs and common output), not recorded on a Windows PC (none was available).
 */
const WHOAMI = `"DESKTOP-4F2K\\Ірина","${SID}"\r\n`;
const SDDL_OK = `O:${SID}G:DUD:PAI(A;OICI;FA;;;${SID})(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)`;
const SDDL_PROFILE_DEFAULT = `O:${SID}G:${SID}D:(A;OICIID;FA;;;SY)(A;OICIID;FA;;;BA)(A;OICIID;FA;;;${SID})`;
const SDDL_USERS = `O:${SID}G:DUD:AI(A;OICIID;FA;;;SY)(A;OICIID;FA;;;BA)(A;OICIID;0x1200a9;;;BU)(A;ID;FR;;;AU)`;

type Call = { file: string; args: string[]; env?: Record<string, string> | undefined };

function runner(answer: (call: Call) => Partial<ReturnType<AclRunner>> = () => ({})): {
  run: AclRunner;
  calls: Call[];
} {
  const calls: Call[] = [];
  const run: AclRunner = (file, args, options) => {
    const call = { file, args: [...args], env: options?.env };
    calls.push(call);
    const base = file.endsWith("whoami.exe") ? { stdout: WHOAMI } : { stdout: "" };
    return { ok: true, code: "0", stderr: "", ...base, ...answer(call) };
  };
  return { run, calls };
}

describe("parseUserSid", () => {
  it("reads the SID from csv output whatever the account name is", () => {
    expect(parseUserSid(WHOAMI)).toBe(SID);
    expect(parseUserSid('"PC\\user name","S-1-5-21-1-2-3-500"')).toBe("S-1-5-21-1-2-3-500");
    expect(parseUserSid("ERROR: not found")).toBeNull();
  });
});

describe("grantArgs", () => {
  it("names SYSTEM, Administrators and the user by SID; a directory passes the right on", () => {
    expect(grantArgs("C:\\Users\\x\\.agent-hub", "dir", SID)).toEqual([
      "C:\\Users\\x\\.agent-hub",
      "/inheritance:r",
      "/grant:r",
      `*${SID_SYSTEM}:(OI)(CI)F`,
      `*${SID_ADMINISTRATORS}:(OI)(CI)F`,
      `*${SID}:(OI)(CI)F`,
    ]);
    expect(grantArgs("C:\\f", "file", SID).slice(3)).toEqual([
      "*S-1-5-18:F",
      "*S-1-5-32-544:F",
      `*${SID}:F`,
    ]);
  });
});

describe("SDDL", () => {
  it("parses the DACL flags and entries", () => {
    const parsed = parseSddl(SDDL_OK);
    expect(parsed?.protectedDacl).toBe(true);
    expect(parsed?.aces.map((ace) => ace.trustee)).toEqual([SID, "SY", "BA"]);
    expect(parseSddl(SDDL_USERS)?.protectedDacl).toBe(false);
    expect(parseSddl(`O:${SID}`)).toBeNull();
  });

  it("names every other account that is allowed in; deny entries and CREATOR OWNER do not count", () => {
    expect(foreignTrustees(SDDL_OK, SID)).toEqual([]);
    expect(foreignTrustees(SDDL_PROFILE_DEFAULT, SID)).toEqual([]);
    expect(foreignTrustees(SDDL_USERS, SID)).toEqual(["Users", "Authenticated Users"]);
    expect(foreignTrustees(`D:P(A;;FA;;;SY)(D;;FA;;;WD)(A;OICIIO;GA;;;CO)`, SID)).toEqual([]);
    expect(foreignTrustees(`D:P(A;;FA;;;S-1-5-21-9-9-9-1002)`, SID)).toEqual([
      "S-1-5-21-9-9-9-1002",
    ]);
    expect(foreignTrustees(`D:P(A;;FA;;;WD)`, SID)).toEqual(["Everyone"]);
  });

  it("an owner and no DACL is open to everyone; text that is not SDDL is not parsed", () => {
    expect(foreignTrustees(`O:${SID}G:DU`, SID)).toEqual(["Everyone (no access list)"]);
    expect(foreignTrustees("", SID)).toBe("unparsed");
    expect(foreignTrustees("Access is denied.", SID)).toBe("unparsed");
  });
});

describe("apply", () => {
  it("resets, then grants by SID; the path is one argument (spaces, Cyrillic)", () => {
    const { run, calls } = runner();
    const acl = createWinAcl({ run, env: ENV });
    const dir = "C:\\Users\\Ірина Коваль\\My Hub\\.agent-hub";
    expect(acl.apply(dir, "dir")).toEqual({ ok: true });
    expect(calls.map((c) => [c.file, ...c.args])).toEqual([
      ["D:\\Win\\System32\\whoami.exe", "/user", "/fo", "csv", "/nh"],
      ["D:\\Win\\System32\\icacls.exe", dir, "/reset"],
      [
        "D:\\Win\\System32\\icacls.exe",
        dir,
        "/inheritance:r",
        "/grant:r",
        "*S-1-5-18:(OI)(CI)F",
        "*S-1-5-32-544:(OI)(CI)F",
        `*${SID}:(OI)(CI)F`,
      ],
    ]);
  });

  it("asks for the SID once", () => {
    const { run, calls } = runner();
    const acl = createWinAcl({ run, env: ENV });
    acl.apply("C:\\a", "file");
    acl.apply("C:\\b", "file");
    expect(calls.filter((c) => c.file.endsWith("whoami.exe"))).toHaveLength(1);
  });

  it("uses the C:\\Windows default when SystemRoot is missing, any key case", () => {
    const first = runner();
    createWinAcl({ run: first.run, env: {} }).apply("C:\\a", "file");
    expect(first.calls[1]?.file).toBe("C:\\Windows\\System32\\icacls.exe");
    const second = runner();
    createWinAcl({ run: second.run, env: { SYSTEMROOT: "E:\\W" } }).apply("C:\\a", "file");
    expect(second.calls[1]?.file).toBe("E:\\W\\System32\\icacls.exe");
  });

  it("returns a failure, never throws: no SID, icacls fails, a path that is not absolute", () => {
    const noSid = runner((c) => (c.file.endsWith("whoami.exe") ? { ok: false, code: "1" } : {}));
    expect(createWinAcl({ run: noSid.run, env: ENV }).apply("C:\\a", "file")).toEqual({
      ok: false,
      reason: "the user's SID cannot be read (whoami /user)",
    });
    const reset = runner((c) => (c.args.includes("/reset") ? { ok: false, code: "5" } : {}));
    expect(createWinAcl({ run: reset.run, env: ENV }).apply("C:\\a", "file")).toEqual({
      ok: false,
      reason: "icacls /reset exited 5",
    });
    const grant = runner((c) => (c.args.includes("/grant:r") ? { ok: false, code: "1332" } : {}));
    expect(createWinAcl({ run: grant.run, env: ENV }).apply("C:\\a", "file")).toEqual({
      ok: false,
      reason: "icacls /grant exited 1332",
    });
    const none = runner();
    const bad = createWinAcl({ run: none.run, env: ENV }).apply("/tmp/x", "file");
    expect(bad.ok).toBe(false);
    expect(createWinAcl({ run: none.run, env: ENV }).apply("/c:", "file").ok).toBe(false);
    expect(createWinAcl({ run: none.run, env: ENV }).apply("-x", "file").ok).toBe(false);
    expect(none.calls).toEqual([]);
  });
});

describe("inspect", () => {
  const sddl = (text: string) =>
    runner((c) => (c.file.endsWith("powershell.exe") ? { stdout: `${text}\r\n` } : {}));

  it("reads the SDDL through PowerShell with the path in the environment", () => {
    const { run, calls } = sddl(SDDL_OK);
    const acl = createWinAcl({ run, env: ENV });
    const path = "C:\\Users\\Ірина Z\\.agent-hub\\config.json";
    expect(acl.inspect(path)).toEqual({ ok: true, protectedDacl: true });
    const ps = calls.find((c) => c.file.endsWith("powershell.exe"));
    expect(ps?.file).toBe("D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
    expect(ps?.env).toEqual({ AGENT_HUB_ACL_PATH: path });
    expect(ps?.args.join(" ")).toContain("Get-Acl -LiteralPath $env:AGENT_HUB_ACL_PATH");
    expect(ps?.args.join(" ")).not.toContain("Ірина");
  });

  it("the profile's default list (user, SYSTEM, Administrators, inherited) is open to nobody else", () => {
    expect(
      createWinAcl({ run: sddl(SDDL_PROFILE_DEFAULT).run, env: ENV }).inspect("C:\\d"),
    ).toEqual({
      ok: true,
      protectedDacl: false,
    });
  });

  it("names who else has access", () => {
    expect(createWinAcl({ run: sddl(SDDL_USERS).run, env: ENV }).inspect("C:\\d")).toEqual({
      ok: false,
      reason: "open",
      foreign: ["Users", "Authenticated Users"],
    });
  });

  it("is unreadable when PowerShell fails or prints something else", () => {
    const failing = runner((c) =>
      c.file.endsWith("powershell.exe") ? { ok: false, code: "1" } : {},
    );
    expect(createWinAcl({ run: failing.run, env: ENV }).inspect("C:\\d")).toEqual({
      ok: false,
      reason: "unreadable",
      detail: "powershell exited 1",
    });
    expect(
      createWinAcl({ run: sddl("Get-Acl : denied").run, env: ENV }).inspect("C:\\d"),
    ).toMatchObject({
      reason: "unreadable",
    });
  });

  it("never runs a tool for a path that could be read as an option", () => {
    const run = vi.fn();
    expect(createWinAcl({ run, env: ENV }).inspect("-Force")).toMatchObject({
      reason: "unreadable",
    });
    expect(run).not.toHaveBeenCalled();
  });
});
