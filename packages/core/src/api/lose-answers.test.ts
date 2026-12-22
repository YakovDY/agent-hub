import { createServer } from "node:http";
import { describe, expect, it } from "vitest";
import { installLoseAnswers } from "./lose-answers.ts";

describe("lost answers of a throwaway hub", () => {
  it("runs a command and drops its answer while asked to, and nothing else", async () => {
    let ran = 0;
    const server = createServer((_request, response) => {
      ran += 1;
      response.end("done");
    });
    let now = 0;
    const lose = installLoseAnswers(server, () => now);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const address = server.address() as { port: number };
    const call = async (path: string) =>
      (await fetch(`http://127.0.0.1:${address.port}${path}`, { method: "POST" })).text();
    try {
      expect(await call("/api/v1/commands/sessions.sendMessage")).toBe("done");
      lose(10);
      await expect(call("/api/v1/commands/sessions.sendMessage")).rejects.toThrow();
      await expect(call("/api/v1/command-outcomes")).rejects.toThrow();
      expect(await call("/api/v1/snapshot")).toBe("done");
      now = 10_000;
      expect(await call("/api/v1/command-outcomes")).toBe("done");
      expect(ran).toBe(5);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });
});
