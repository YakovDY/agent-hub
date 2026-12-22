/** FB-49 P6: launch candidates and the provider choice (AD-111). */
import { ErrorCodes, type ProviderInfo } from "@agent-hub/contract";
import { describe, expect, it } from "vitest";
import { LaunchService } from "./launch.ts";

const info = (id: string, launch = true, state: ProviderInfo["state"] = "on"): ProviderInfo =>
  ({
    id,
    name: id,
    version: "1",
    state,
    capabilities: { launch },
    texts: {},
    notices: [],
  }) as never;

function service(providers: ProviderInfo[], available: Record<string, boolean> = {}) {
  const calls: string[] = [];
  const launch = new LaunchService({
    gateway: {
      call: (async (target: { provider?: string }, op: string) => {
        calls.push(`${target.provider}:${op}`);
        if (target.provider === "broken") throw new Error("down");
        return { available: available[target.provider ?? ""] ?? true, options: [] };
      }) as never,
    },
    providers: () => providers,
    markersMatch: (_p, provider) => provider === "a",
    rootOf: (id) => (id === "p1" ? "/proj" : null),
  });
  return { launch, calls };
}

describe("LaunchService: sign-in warning and folder trust (FB-95)", () => {
  const described = (extra: Record<string, unknown>, known = false) =>
    new LaunchService({
      gateway: { call: (async () => ({ available: true, options: [], ...extra })) as never },
      providers: () => [info("a")],
      markersMatch: () => false,
      rootOf: () => "/proj",
      trustKnown: () => known,
    });

  it("passes the plugin's warning and asks for trust only when needed", async () => {
    const [ask] = (
      await described({ warningCode: "signed_out", folderTrust: "ask" }).candidates("p1")
    ).providers;
    expect(ask).toMatchObject({ warningCode: "signed_out", trustRequired: true });
    const [known] = (await described({ folderTrust: "ask" }, true).candidates("p1")).providers;
    expect(known).not.toHaveProperty("trustRequired");
    const [trusted] = (await described({ folderTrust: "trusted" }).candidates("p1")).providers;
    expect(trusted).not.toHaveProperty("trustRequired");
    expect(trusted).not.toHaveProperty("warningCode");
  });

  it("does not overrule a machine's answer with its own records (FB-83)", async () => {
    const machine = { ...info("pc"), machine: {} as never };
    const service = new LaunchService({
      gateway: {
        call: (async () => ({ available: true, options: [], folderTrust: "ask" })) as never,
      },
      providers: () => [machine],
      markersMatch: () => false,
      rootOf: () => "C:\\work",
      ownerOf: () => "pc",
      trustKnown: () => true,
    });
    const [only] = (await service.candidates("p1")).providers;
    expect(only).toMatchObject({ trustRequired: true });
  });
});

describe("LaunchService", () => {
  it("lists launch-capable providers with markersMatch and keeps a failing one unavailable", async () => {
    const { launch } = service([
      info("a"),
      info("b", false),
      info("broken"),
      info("c", true, "off"),
    ]);
    const result = await launch.candidates("p1");
    expect(result.providers.map((c) => [c.provider, c.available, c.markersMatch])).toEqual([
      ["a", true, true],
      ["broken", false, false],
    ]);
  });

  it("refuses an unknown project", async () => {
    await expect(service([info("a")]).launch.candidates("nope")).rejects.toMatchObject({
      statusCode: 404,
      code: ErrorCodes.projectNotFound,
    });
  });

  it("picks the only available candidate and needs a name when there are two", async () => {
    await expect(service([info("a")]).launch.pick("p1", undefined)).resolves.toBe("a");
    await expect(
      service([info("a"), info("b")], { a: false }).launch.pick("p1", undefined),
    ).resolves.toBe("b");
    // One launch-capable plugin: chosen without asking it to describe.
    const one = service([info("a")], { a: false });
    await expect(one.launch.pick("p1", undefined)).resolves.toBe("a");
    expect(one.calls).toEqual([]);
    await expect(
      service([info("a"), info("b")]).launch.pick("p1", undefined),
    ).rejects.toMatchObject({ statusCode: 400, details: { reason: "provider_required" } });
  });

  it("takes a named launch-capable provider and refuses any other", async () => {
    const { launch, calls } = service([info("a"), info("b")]);
    await expect(launch.pick("p1", "b")).resolves.toBe("b");
    expect(calls).toEqual([]);
    await expect(launch.pick("p1", "zzz")).rejects.toMatchObject({ statusCode: 422 });
  });

  it("answers unsupported when nothing can launch", async () => {
    await expect(service([]).launch.pick("p1", undefined)).rejects.toMatchObject({
      statusCode: 422,
    });
  });
});
