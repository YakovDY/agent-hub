/** The launch spec (E02 story 6): `devMcpServers` reaches a host only from a dev core. */
import { HostSpec } from "@agent-hub/contract/host";
import { describe, expect, it } from "vitest";
import { launchSpecOf } from "./launcher.ts";

const SERVERS = {
  "agent-hub": { type: "stdio", command: "/usr/local/bin/node", args: ["main.ts"] },
};

function spec(
  coreDev: boolean,
  devMcpServers?: Record<string, unknown>,
  swttchHolder?: { registryDir: string } | null,
) {
  return launchSpecOf({
    sessionId: "11111111-1111-4111-8111-111111111111",
    projectRoot: "/w/proj",
    input: { model: "haiku" },
    title: null,
    config: { claudeBin: "/bin/claude", hostIdleStopMin: 60, devMcpServers },
    paths: { hosts: "/h/hosts", hostToken: "/h/host.token", logs: "/h/logs" },
    coreDev,
    swttchHolder,
  });
}

describe("launchSpecOf", () => {
  it("copies devMcpServers into the host spec only for a dev core", () => {
    const dev = HostSpec.parse(spec(true, SERVERS));
    expect(dev).toMatchObject({ coreDev: true, devMcpServers: SERVERS, model: "haiku" });
    const prod = HostSpec.parse(spec(false, SERVERS));
    expect(prod.coreDev).toBe(false);
    expect("devMcpServers" in prod).toBe(false);
    expect("devMcpServers" in HostSpec.parse(spec(true))).toBe(false);
  });

  it("carries swttchHolder only when the gate gave a registry dir (FB-7)", () => {
    const on = HostSpec.parse(spec(false, undefined, { registryDir: "/r/cli-registry" }));
    expect(on.swttchHolder).toEqual({ registryDir: "/r/cli-registry" });
    expect("swttchHolder" in HostSpec.parse(spec(false, undefined, null))).toBe(false);
    expect("swttchHolder" in HostSpec.parse(spec(false))).toBe(false);
  });

  it("starts at the project root", () => {
    expect(spec(false)).toMatchObject({ mode: "launch", projectRoot: "/w/proj", cwd: "/w/proj" });
  });
});
