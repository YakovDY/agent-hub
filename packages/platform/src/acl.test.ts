import { describe, expect, it, vi } from "vitest";
import {
  type AclRunner,
  createWinAcl,
  foreignTrustees,
  parseSddl,
  parseUserSid,
  privateSddl,
  runToolSync,
} from "./acl.ts";

const SID = "S-1-5-21-1004336348-1177238915-682003330-1001";
const ENV = { SystemRoot: "D:\\Win" };

/**
 * Samples. `whoami /user /fo csv /nh` and `(Get-Acl).Sddl` are written from knowledge of the
 * formats (docs and common output), not recorded on a Windows PC (none was available).
 */
const WHOAMI = `"DESKTOP-4F2K\\Тарас","${SID}"\r\n`;
const SDDL_OK = `O:${SID}G:DUD:PAI(A;OICI;FA;;;${SID})(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)`;
const SDDL_PROFILE_DEFAULT = `O:${SID}G:${SID}D:(A;OICIID;FA;;;SY)(A;OICIID;FA;;;BA)(A;OICIID;FA;;;${SID})`;
const SDDL_USERS = `O:${SID}G:DUD:AI(A;OICIID;FA;;;SY)(A;OICIID;FA;;;BA)(A;OICIID;0x1200a9;;;BU)(A;ID;FR;;;AU)`;

type Call = { file: string; args: string[]; env?: Record<string, string | undefined> | undefined };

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

describe("privateSddl", () => {
  it("is one protected DACL naming SYSTEM, Administrators and the user by SID", () => {
    expect(privateSddl("dir", SID)).toBe(`D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;${SID})`);
    expect(privateSddl("file", SID)).toBe(`D:P(A;;FA;;;SY)(A;;FA;;;BA)(A;;FA;;;${SID})`);
  });
});

describe("SDDL", () => {
  it("parses the DACL flags, owner and entries", () => {
    const parsed = parseSddl(SDDL_OK);
    expect(parsed).toMatchObject({ kind: "ok", owner: SID, protectedDacl: true });
    expect(parsed.kind === "ok" && parsed.aces.map((ace) => ace.trustee)).toEqual([
      SID,
      "SY",
      "BA",
    ]);
    expect(parseSddl(SDDL_USERS)).toMatchObject({ kind: "ok", protectedDacl: false });
    expect(parseSddl(`O:${SID}`)).toEqual({ kind: "nodacl", owner: SID });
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

  it("a foreign owner is reported; the user, SYSTEM and Administrators may own", () => {
    const dacl = "D:P(A;;FA;;;SY)";
    expect(foreignTrustees(`O:S-1-5-21-9-9-9-1002G:DU${dacl}`, SID)).toEqual([
      "owner S-1-5-21-9-9-9-1002",
    ]);
    expect(foreignTrustees(`O:BUG:DU${dacl}`, SID)).toEqual(["owner Users"]);
    for (const owner of [SID, "SY", "BA", "S-1-5-32-544", "S-1-5-18"]) {
      expect(foreignTrustees(`O:${owner}G:DU${dacl}`, SID), owner).toEqual([]);
    }
  });

  it("LA is the user only when the user's SID ends in -500", () => {
    const sddl = "O:LAG:DUD:P(A;;FA;;;LA)";
    expect(foreignTrustees(sddl, "S-1-5-21-1-2-3-500")).toEqual([]);
    expect(foreignTrustees(sddl, SID)).toEqual(["owner LA", "LA"]);
  });

  it("an owner and no DACL is open to everyone; text that is not SDDL is not parsed", () => {
    expect(foreignTrustees(`O:${SID}G:DU`, SID)).toEqual(["Everyone (no access list)"]);
    expect(foreignTrustees("", SID)).toBe("unparsed");
    expect(foreignTrustees("Access is denied.", SID)).toBe("unparsed");
  });

  it("conditional entries, NO_ACCESS_CONTROL and odd shapes never pass as private", () => {
    expect(foreignTrustees(`O:${SID}D:P(XA;;FA;;;SY;(Member_of {SID(BA)}))`, SID)).toBe("unparsed");
    expect(foreignTrustees(`O:${SID}D:P(XA;;FA;;;WD)`, SID)).toBe("unparsed");
    expect(foreignTrustees(`O:${SID}D:NO_ACCESS_CONTROL`, SID)).toBe("unparsed");
    expect(foreignTrustees(`O:${SID}D:P(A;;FA;;;SY)junk`, SID)).toBe("unparsed");
    expect(foreignTrustees(`O:${SID}D:P(A;;FA;;SY)`, SID)).toBe("unparsed");
    expect(foreignTrustees(`O:${SID}D:P(AU;;FA;;;SY)`, SID)).toBe("unparsed");
  });
});

describe("apply", () => {
  const POWERSHELL = "D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
  const reading = (sddl: string, extra: (c: Call) => Partial<ReturnType<AclRunner>> = () => ({})) =>
    runner((c) => {
      const mine = extra(c);
      if (Object.keys(mine).length > 0) return mine;
      return c.file.endsWith("powershell.exe") && c.env?.AGENT_HUB_ACL_SDDL === undefined
        ? { stdout: `${sddl}\r\n` }
        : {};
    });

  it("reads first, then sets ONE protected list through PowerShell; no icacls, no /reset", () => {
    const { run, calls } = reading(SDDL_USERS);
    const acl = createWinAcl({ run, env: ENV });
    const dir = "C:\\Users\\Тарас Приклад\\My Hub\\.agent-hub";
    expect(acl.apply(dir, "dir")).toEqual({ ok: true });
    expect(calls.map((c) => c.file)).toEqual([
      "D:\\Win\\System32\\whoami.exe",
      POWERSHELL,
      POWERSHELL,
    ]);
    const write = calls[2];
    expect(write?.env).toStrictEqual({
      PSModulePath: undefined,
      AGENT_HUB_ACL_PATH: dir,
      AGENT_HUB_ACL_KIND: "dir",
      AGENT_HUB_ACL_SDDL: privateSddl("dir", SID),
    });
    expect(write?.args.join(" ")).toContain("SetSecurityDescriptorSddlForm");
    expect(write?.args.join(" ")).not.toContain("Тарас");
    expect(calls.some((c) => c.file.includes("icacls") || c.args.includes("/reset"))).toBe(false);
  });

  it("does nothing when the list is already private and protected", () => {
    const { run, calls } = reading(SDDL_OK);
    expect(createWinAcl({ run, env: ENV }).apply("C:\\a", "file")).toEqual({ ok: true });
    expect(calls.filter((c) => c.env?.AGENT_HUB_ACL_SDDL !== undefined)).toEqual([]);
  });

  it("a list that only inherits (private, not protected) is set protected", () => {
    const { run, calls } = reading(SDDL_PROFILE_DEFAULT);
    createWinAcl({ run, env: ENV }).apply("C:\\a", "file");
    expect(calls.filter((c) => c.env?.AGENT_HUB_ACL_SDDL !== undefined)).toHaveLength(1);
  });

  it("a failed write is one call that leaves the old list: nothing opened, nothing reset", () => {
    const { run, calls } = reading(SDDL_USERS, (c) =>
      c.env?.AGENT_HUB_ACL_SDDL === undefined ? {} : { ok: false, code: "1" },
    );
    expect(createWinAcl({ run, env: ENV }).apply("C:\\d", "dir")).toEqual({
      ok: false,
      reason: "set access list exited 1",
    });
    const writes = calls.filter((c) => c.env?.AGENT_HUB_ACL_SDDL !== undefined);
    expect(writes).toHaveLength(1);
    // The only change a write makes is the protected private list: never a wider one.
    expect(writes[0]?.env?.AGENT_HUB_ACL_SDDL).toBe(privateSddl("dir", SID));
    expect(calls.some((c) => c.file.includes("icacls"))).toBe(false);
  });

  it("an object owned by someone else cannot be fixed by a DACL: refused, nothing written", () => {
    const { run, calls } = reading(`O:S-1-5-21-9-9-9-1002G:DUD:P(A;;FA;;;SY)`);
    const out = createWinAcl({ run, env: ENV }).apply("C:\\a", "file");
    expect(out).toEqual({ ok: false, reason: "the object is owner S-1-5-21-9-9-9-1002" });
    expect(calls.filter((c) => c.env?.AGENT_HUB_ACL_SDDL !== undefined)).toEqual([]);
  });

  it("asks for the SID again after a failed whoami, and never caches the failure", () => {
    let fail = true;
    const { run, calls } = reading(SDDL_USERS, (c) =>
      c.file.endsWith("whoami.exe") && fail ? { ok: false, code: "1" } : {},
    );
    const acl = createWinAcl({ run, env: ENV });
    expect(acl.userSid()).toBeNull();
    expect(acl.apply("C:\\a", "file")).toEqual({
      ok: false,
      reason: "the user's SID cannot be read (whoami /user)",
    });
    fail = false;
    expect(acl.userSid()).toBe(SID);
    expect(acl.userSid()).toBe(SID);
    expect(calls.filter((c) => c.file.endsWith("whoami.exe"))).toHaveLength(3);
  });

  it("uses the C:\\Windows default when SystemRoot is missing, any key case", () => {
    const first = reading(SDDL_USERS);
    createWinAcl({ run: first.run, env: {} }).apply("C:\\a", "file");
    expect(first.calls[1]?.file).toBe(
      "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    );
    const second = reading(SDDL_USERS);
    createWinAcl({ run: second.run, env: { SYSTEMROOT: "E:\\W" } }).apply("C:\\a", "file");
    expect(second.calls[0]?.file).toBe("E:\\W\\System32\\whoami.exe");
  });

  it("a path that could be read as an option never reaches a tool", () => {
    const none = runner();
    const acl = createWinAcl({ run: none.run, env: ENV });
    for (const bad of ["/tmp/x", "/c:", "-x"]) expect(acl.apply(bad, "file").ok).toBe(false);
    expect(none.calls).toEqual([]);
  });
});

describe("inspect", () => {
  const sddl = (text: string) =>
    runner((c) => (c.file.endsWith("powershell.exe") ? { stdout: `${text}\r\n` } : {}));

  it("reads the SDDL through PowerShell with the path in the environment", () => {
    const { run, calls } = sddl(SDDL_OK);
    const acl = createWinAcl({ run, env: ENV });
    const path = "C:\\Users\\Тарас Z\\.agent-hub\\config.json";
    expect(acl.inspect(path)).toEqual({ ok: true, protectedDacl: true });
    const ps = calls.find((c) => c.file.endsWith("powershell.exe"));
    expect(ps?.file).toBe("D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
    // PSModulePath is removed for the child (M3), and no cmdlet is used.
    expect(ps?.env).toStrictEqual({ PSModulePath: undefined, AGENT_HUB_ACL_PATH: path });
    expect(ps?.args.join(" ")).toContain("GetAccessControl().GetSecurityDescriptorSddlForm");
    expect(ps?.args.join(" ")).not.toMatch(/Get-Acl|Set-Acl/);
    expect(ps?.args.join(" ")).not.toContain("Тарас");
  });

  it("the profile's default list (user, SYSTEM, Administrators, inherited) is open to nobody else", () => {
    expect(
      createWinAcl({ run: sddl(SDDL_PROFILE_DEFAULT).run, env: ENV }).inspect("C:\\d"),
    ).toEqual({
      ok: true,
      protectedDacl: false,
    });
  });

  it("a foreign owner is open; an unreadable SID is unreadable, not a foreign entry", () => {
    expect(
      createWinAcl({
        run: sddl(`O:S-1-5-21-9-9-9-1002G:DUD:P(A;;FA;;;SY)`).run,
        env: ENV,
      }).inspect("C:\\d"),
    ).toEqual({ ok: false, reason: "open", foreign: ["owner S-1-5-21-9-9-9-1002"] });
    const noSid = runner((c) =>
      c.file.endsWith("whoami.exe") ? { ok: false, code: "1" } : { stdout: SDDL_OK },
    );
    expect(createWinAcl({ run: noSid.run, env: ENV }).inspect("C:\\d")).toEqual({
      ok: false,
      reason: "unreadable",
      detail: "the user's SID cannot be read (whoami /user)",
    });
  });

  it("a null DACL and a conditional entry are not private", () => {
    expect(createWinAcl({ run: sddl(`O:${SID}G:DU`).run, env: ENV }).inspect("C:\\d")).toEqual({
      ok: false,
      reason: "open",
      foreign: ["Everyone (no access list)"],
    });
    expect(
      createWinAcl({ run: sddl(`O:${SID}D:P(XA;;FA;;;SY;(@User.x==1))`).run, env: ENV }).inspect(
        "C:\\d",
      ),
    ).toMatchObject({ reason: "unreadable" });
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

describe("runToolSync environment", () => {
  it("removes a variable whatever its key case, adds the others", () => {
    process.env.pSmOdUlEpAtH = "x";
    try {
      const out = runToolSync(
        process.execPath,
        ["-p", "[process.env.pSmOdUlEpAtH, process.env.MINE].join('|')"],
        {
          env: { PSModulePath: undefined, MINE: "m" },
        },
      );
      expect(out.stdout.trim()).toBe("|m");
    } finally {
      delete process.env.pSmOdUlEpAtH;
    }
  });
});
