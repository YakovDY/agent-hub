/**
 * FB-83 R6: the way of the bytes against a hostile other hub on a real loopback socket. The
 * link is a stand-in; the listener, the requests and the pipes are the real ones.
 */
import { createServer, type IncomingMessage, request, type ServerResponse } from "node:http";
import { connect, type Socket } from "node:net";
import { CORE_BYTES_FEATURE, type MachineLinkStatus } from "@agent-hub/contract";
import { BYTES_TICKET_HEADER, type OpArgs } from "@agent-hub/contract/provider/v2";
import { discardBody, LINGER_MS } from "@agent-hub/platform/linger";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ANSWER_MS,
  type Bytes,
  createBytes,
  DOWNLOAD_SLOTS,
  HEAD_BYTES,
  HEAD_STEP_MS,
  LISTENER_IDLE_MS,
  QUEUE_MAX,
  READER_MS,
  RELEASE_MS,
  SILENCE_MS,
  TICKET_MS,
  UPLOAD_SLOTS,
} from "./bytes.ts";
import type { Timers } from "./http.ts";
import type { RemoteLink } from "./link.ts";

/** A clock the test moves; nothing fires by itself. */
class Clock implements Timers {
  now = 0;
  private next = 0;
  private readonly armed = new Map<number, { at: number; fn: () => void }>();
  setTimeout = (fn: () => void, ms: number): unknown => {
    this.next += 1;
    this.armed.set(this.next, { at: this.now + ms, fn });
    return this.next;
  };
  clearTimeout = (handle: unknown): void => {
    this.armed.delete(handle as number);
  };
  advance(ms: number): void {
    this.now += ms;
    for (const [id, one] of [...this.armed]) {
      if (one.at <= this.now && this.armed.delete(id)) one.fn();
    }
  }
}

class FakeLink {
  status = { link: "online" } as MachineLinkStatus;
  features: string[] = [CORE_BYTES_FEATURE];
  state: object | null = {};
  origin = "";
  issued = 0;
  token = "";
  readonly forgotten: string[] = [];
  private readonly listeners = new Set<(status: MachineLinkStatus) => void>();

  async streamAuth() {
    if (this.token === "") {
      this.issued += 1;
      this.token = `token-${this.issued}`;
    }
    return { origin: this.origin, token: this.token };
  }
  forgetToken(token: string) {
    this.forgotten.push(token);
    this.token = "";
  }
  onStatus(listener: (status: MachineLinkStatus) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  set(link: MachineLinkStatus["link"]) {
    this.status = { ...this.status, link };
    for (const listener of this.listeners) listener(this.status);
  }
}

const SID = "p.codex.s1";
const ART = "art_01J9Z3K5V7X8Y9Z0A1B2C3D4E5";
const download: OpArgs<"bytes.open"> = { kind: "artifact", sessionId: SID, artifactId: ART };

interface Got {
  status: number;
  headers: Record<string, unknown>;
  body: Buffer;
  /** Whether the whole declared body came. */
  complete: boolean;
}

describe("the way of the bytes", () => {
  let clock: Clock;
  let link: FakeLink;
  let bytes: Bytes;
  let there: ReturnType<typeof createServer>;
  let answer: (request: IncomingMessage, response: ServerResponse) => void;
  let seen: IncomingMessage[];
  const sockets = new Set<Socket>();

  beforeEach(async () => {
    clock = new Clock();
    link = new FakeLink();
    seen = [];
    answer = (_request, response) => response.end("the file");
    there = createServer((incoming, response) => {
      seen.push(incoming);
      answer(incoming, response);
    });
    there.on("connection", (socket) => {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
    });
    await new Promise<void>((resolve) => there.listen(0, "127.0.0.1", resolve));
    link.origin = `http://127.0.0.1:${(there.address() as { port: number }).port}`;
    bytes = createBytes(link as unknown as RemoteLink, { timers: clock });
  });
  afterEach(async () => {
    bytes.stop();
    there.closeAllConnections();
    await new Promise((resolve) => there.close(resolve));
  });

  const until = async (what: () => boolean) => {
    const end = Date.now() + 5000;
    while (!what()) {
      if (Date.now() > end) throw new Error("timed out");
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };

  /** One request to the listener, as the core makes it; rejects when nothing is answered. */
  function fetchAt(
    address: { port: number; ticket: string },
    headers: Record<string, string> = {},
    method = "GET",
  ) {
    const made = request({
      host: "127.0.0.1",
      port: address.port,
      method,
      agent: false,
      headers: { [BYTES_TICKET_HEADER]: address.ticket, ...headers },
    });
    const got = new Promise<Got>((resolve, reject) => {
      made.on("error", reject);
      made.on("response", (response) => {
        const pieces: Buffer[] = [];
        response.on("data", (piece) => pieces.push(piece));
        response.on("error", () => {});
        response.on("close", () =>
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers,
            body: Buffer.concat(pieces),
            complete: response.complete,
          }),
        );
      });
    });
    made.end();
    return { made, got };
  }

  const run = async (args: OpArgs<"bytes.open"> = download) => fetchAt(await bytes.open(args)).got;
  const codeOf = (got: Got) => JSON.parse(got.body.toString()).code;

  it("passes a file through, with the other hub's ids and this link's token", async () => {
    answer = (_request, response) => {
      response.writeHead(200, {
        "content-length": 8,
        "x-agent-hub-changed": "1",
        "content-type": "text/html",
        "set-cookie": "a=b",
      });
      response.end("the file");
    };
    const got = await run();
    expect([got.status, got.body.toString(), got.complete]).toEqual([200, "the file", true]);
    expect(got.headers["content-length"]).toBe("8");
    expect(got.headers["content-type"]).toBe("application/octet-stream");
    expect(got.headers["x-agent-hub-changed"]).toBe("1");
    expect(got.headers["set-cookie"]).toBeUndefined();
    expect(seen[0]?.url).toBe(`/api/v1/artifacts/${ART}/content?sessionId=codex%3As1`);
    expect(seen[0]?.headers).toMatchObject({
      authorization: "Bearer token-1",
      "accept-encoding": "identity",
    });

    await run({ kind: "file", sessionId: "s1", path: "C:\\work\\a b.md" });
    expect(seen[1]?.url).toBe("/api/v1/sessions/s1/file?path=C%3A%5Cwork%5Ca%20b.md");
  });

  it("answers nothing without a good ticket, and a ticket works once and for a minute", async () => {
    const address = await bytes.open(download);
    expect(address.ticket).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const wrong = `${address.ticket.slice(1)}${address.ticket[0]}`;
    for (const made of [
      fetchAt({ ...address, ticket: wrong }),
      fetchAt({ ...address, ticket: "" }),
      // A web page would send its origin, and a rebound name its own host.
      fetchAt(address, { origin: "https://evil.example" }),
      fetchAt(address, { host: "evil.example" }),
    ]) {
      await expect(made.got).rejects.toThrow(/socket hang up|ECONNRESET/);
    }
    expect((await fetchAt(address).got).status).toBe(200);
    await expect(fetchAt(address).got).rejects.toThrow(/socket hang up|ECONNRESET/);

    // The method the ticket is not for spends it.
    const spent = await bytes.open(download);
    await expect(fetchAt(spent, {}, "POST").got).rejects.toThrow();
    await expect(fetchAt(spent).got).rejects.toThrow();

    const late = await bytes.open(download);
    clock.advance(TICKET_MS);
    await expect(fetchAt(late).got).rejects.toThrow();
    expect(seen).toHaveLength(1);
  });

  it("closes the listener when nothing has waited for it for a minute", async () => {
    const address = await bytes.open(download);
    await fetchAt(address).got;
    clock.advance(LISTENER_IDLE_MS);
    await new Promise<void>((resolve) => {
      connect({ host: "127.0.0.1", port: address.port })
        .once("error", () => resolve())
        .once("connect", () => expect.unreachable("still listening"));
    });
    expect((await run()).status).toBe(200);
  });

  it.each([
    ["an encoded body", { "content-length": "8", "content-encoding": "gzip" }],
    ["a body without a length", {}],
  ])("refuses %s", async (_name, headers) => {
    answer = (_request, response) => {
      response.writeHead(200, headers);
      response.write("the file");
      response.end();
    };
    const got = await run();
    expect([got.status, codeOf(got)]).toEqual([502, "channel_failed"]);
  });

  it("refuses a redirect, and passes only a known code of the other hub", async () => {
    answer = (_request, response) => {
      response.writeHead(302, { location: "http://127.0.0.1:1/" }).end();
    };
    expect(codeOf(await run())).toBe("channel_failed");
    const coded = (code: string) => {
      answer = (_request, response) => {
        response.writeHead(404).end(JSON.stringify({ error: { code, message: "MARK" } }));
      };
    };
    coded("artifact_missing");
    const known = await run();
    expect(known.body.toString()).toBe('{"code":"artifact_missing"}');
    coded("token_expired");
    expect(codeOf(await run())).toBe("channel_failed");
  });

  it("never delivers a cut file as a whole one", async () => {
    answer = (_request, response) => {
      response.writeHead(200, { "content-length": 100 });
      response.write("only this");
      setTimeout(() => response.socket?.destroy(), 20);
    };
    const short = await run();
    expect([short.status, short.complete]).toEqual([200, false]);

    // More than declared: what is past the length never comes through.
    answer = (incoming) => {
      incoming.socket.end("HTTP/1.1 200 OK\r\nContent-Length: 4\r\n\r\nmore than four");
    };
    const long = await run();
    expect(long.body.length).toBeLessThanOrEqual(4);
  });

  it("signs in again once after a 401", async () => {
    answer = (incoming, response) => {
      if (incoming.headers.authorization === "Bearer token-1") response.writeHead(401).end();
      else response.end("the file");
    };
    expect((await run()).body.toString()).toBe("the file");
    expect(link.forgotten).toEqual(["token-1"]);

    answer = (_request, response) => void response.writeHead(401).end();
    const got = await run();
    expect([got.status, codeOf(got)]).toEqual([502, "transfer_interrupted"]);
    expect(seen).toHaveLength(4);
  });

  it("gives up a silent hub, and leaves no socket open", async () => {
    answer = () => {};
    const first = run();
    await until(() => seen.length === 1);
    clock.advance(SILENCE_MS);
    expect(codeOf(await first)).toBe("transfer_interrupted");

    answer = (_request, response) => {
      response.writeHead(200, { "content-length": 10 });
      response.write("half");
    };
    const made = fetchAt(await bytes.open(download));
    await new Promise((resolve) =>
      made.made.once("response", (response) => response.once("data", resolve)),
    );
    clock.advance(SILENCE_MS);
    expect((await made.got).complete).toBe(false);
    await until(() => sockets.size === 0);
  });

  it("says unreachable when nothing left, and refuses an old hub or a lost one at once", async () => {
    link.origin = "http://127.0.0.1:1";
    const got = await run();
    expect([got.status, codeOf(got)]).toEqual([502, "machine_unreachable"]);
    link.origin = "http://192.0.2.1";
    expect(codeOf(await run())).toBe("channel_failed");

    link.features = [];
    await expect(bytes.open(download)).rejects.toMatchObject({
      details: { code: "machine_outdated", status: 409 },
    });
    link.features = [CORE_BYTES_FEATURE];
    link.set("offline");
    await expect(bytes.open(download)).rejects.toMatchObject({
      details: { code: "machine_unreachable" },
    });
  });

  it("ends the transfers when the link is lost, not while it is only reconnecting", async () => {
    const responses: ServerResponse[] = [];
    answer = (_request, response) => void responses.push(response);
    const waiting = run();
    await until(() => responses.length === 1);
    link.set("connecting");
    responses[0]?.end("the file");
    expect((await waiting).status).toBe(200);

    link.set("online");
    const lost = run();
    await until(() => responses.length === 2);
    link.set("offline");
    expect(codeOf(await lost)).toBe("transfer_interrupted");
    await until(() => sockets.size === 0);
  });

  it("keeps its slots through many transfers the reader drops", async () => {
    answer = (_request, response) => {
      response.writeHead(200, { "content-length": 10 });
      response.write("half");
    };
    for (let round = 0; round < 3; round += 1) {
      const made = [];
      for (let i = 0; i < DOWNLOAD_SLOTS + 10; i += 1) {
        made.push(fetchAt(await bytes.open(download)));
      }
      for (const one of made) one.got.catch(() => {});
      await until(() => sockets.size === DOWNLOAD_SLOTS);
      // The waiting ones first, then the running ones; and both mixed.
      for (const one of round === 0 ? [...made].reverse() : made) one.made.destroy();
      await until(() => sockets.size === 0);
    }
    answer = (_request, response) => response.end("the file");
    const all = [];
    for (let i = 0; i < DOWNLOAD_SLOTS * 2; i += 1) all.push(run());
    expect((await Promise.all(all)).map((got) => got.status)).toEqual(Array(8).fill(200));
  });

  it("holds a slot for a reader that takes nothing for two minutes at most, and few bytes", async () => {
    const size = 64 * 1024 * 1024;
    const responses: ServerResponse[] = [];
    let taken = 0;
    answer = (_request, response) => {
      responses.push(response);
      response.writeHead(200, { "content-length": size });
      const piece = Buffer.alloc(64 * 1024);
      const more = () => {
        while (taken < size && !response.destroyed) {
          taken += piece.length;
          if (!response.write(piece)) return void response.once("drain", more);
        }
      };
      more();
    };
    const made = fetchAt(await bytes.open(download));
    made.got.catch(() => {});
    made.made.removeAllListeners("response");
    await new Promise<void>((resolve) =>
      made.made.once("response", (response) => {
        response.on("error", () => {});
        response.pause();
        resolve();
      }),
    );
    let last = -1;
    while (last !== taken) {
      last = taken;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    // What the sockets on the way hold, whatever the size of the file. Linux grows its buffers by
    // itself, up to about 10 MB (4 to send, 6 to receive) on each of the two connections.
    expect(taken).toBeLessThan(24 * 1024 * 1024);
    clock.advance(SILENCE_MS);
    expect(responses[0]?.destroyed).toBe(false);
    clock.advance(READER_MS);
    await until(() => sockets.size === 0);
    made.made.destroy();
  });

  it("lets 4 run and 20 wait, and refuses the next", async () => {
    const responses: ServerResponse[] = [];
    answer = (_request, response) => void responses.push(response);
    const all = [];
    for (let i = 0; i < DOWNLOAD_SLOTS + QUEUE_MAX; i += 1) {
      all.push(fetchAt(await bytes.open(download)));
      // In order, so that the last one is the one refused.
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    await until(() => responses.length === DOWNLOAD_SLOTS);
    const extra = await run();
    expect([extra.status, codeOf(extra)]).toEqual([429, "rate_limited"]);
    // Waiting for a slot is no silence.
    answer = (_request, response) => response.end("x");
    clock.advance(SILENCE_MS - 1);
    for (const response of responses) response.end("x");
    const got = await Promise.all(all.map((one) => one.got));
    expect(got.map((one) => one.status)).toEqual(Array(24).fill(200));
  });

  const upload = (length: number, name = "a b.txt"): OpArgs<"bytes.open"> => ({
    kind: "upload",
    sessionId: SID,
    name,
    length,
  });
  const UPLOADED = {
    uploadId: "upl_01J9Z3K5V7X8Y9Z0A1B2C3D4E5",
    name: "a b.txt",
    kind: "text",
    mime: "text/plain",
    bytes: 8,
    sessionId: "codex:s1",
    expiresAt: "2026-12-23T10:00:00.000Z",
  };

  /** One upload as the core sends it: `body` goes out, `length` is declared. */
  async function post(length: number, body: string | null, args = upload(length)) {
    const address = await bytes.open(args);
    const made = request({
      host: "127.0.0.1",
      port: address.port,
      method: "POST",
      agent: false,
      headers: { [BYTES_TICKET_HEADER]: address.ticket, "content-length": length },
    });
    const got = new Promise<{ status: number; body: Record<string, unknown> }>(
      (resolve, reject) => {
        made.on("error", reject);
        made.on("response", (response) => {
          let text = "";
          response.on("data", (piece) => {
            text += piece;
          });
          response.on("end", () =>
            resolve({ status: response.statusCode ?? 0, body: JSON.parse(text) }),
          );
        });
      },
    );
    if (body !== null) made.end(body);
    return { made, got };
  }

  /** The other hub reads the whole body and answers as it does. */
  const stores = () => {
    const bodies: string[] = [];
    answer = (incoming, response) => {
      let text = "";
      incoming.on("data", (piece) => {
        text += piece;
      });
      incoming.on("end", () => {
        bodies.push(text);
        response.writeHead(201).end(JSON.stringify(UPLOADED));
      });
    };
    return bodies;
  };

  it("sends an upload once, with its name, length and session", async () => {
    const bodies = stores();
    const got = await (await post(8, "the file", upload(8, "a b\uD800.txt"))).got;
    expect([got.status, got.body.uploadId]).toEqual([200, UPLOADED.uploadId]);
    expect(bodies).toEqual(["the file"]);
    expect(seen[0]?.url).toBe("/api/v1/uploads?sessionId=codex%3As1");
    expect(seen[0]?.headers).toMatchObject({
      "content-length": "8",
      "content-type": "application/octet-stream",
      "x-upload-name": "a%20b%EF%BF%BD.txt",
    });
  });

  it("does not send an upload again after a 401", async () => {
    answer = (incoming, response) => {
      incoming.resume();
      response.writeHead(401).end();
    };
    const got = await (await post(8, "the file")).got;
    expect([got.status, got.body.code]).toEqual([502, "transfer_interrupted"]);
    expect(seen).toHaveLength(1);
    expect(link.forgotten).toEqual(["token-1"]);
  });

  /** The other hub refuses as a real one does: the answer first, then the rest is dropped. */
  const refuses = () => {
    const text = JSON.stringify({ error: { code: "upload_too_large" } });
    answer = (incoming, response) => {
      response.writeHead(413, { connection: "close", "content-length": text.length }).write(text);
      void discardBody(incoming).then(() => response.end());
    };
  };

  it("passes the refusal that comes before the body is all there", async () => {
    refuses();
    const { made, got } = await post(4 * 1024 * 1024, null);
    made.write(Buffer.alloc(64 * 1024));
    expect((await got).body).toEqual({ code: "upload_too_large" });
    made.destroy();
    await until(() => sockets.size === 0);
  });

  it("lets the core read a refusal while it still sends, and then takes no more", async () => {
    refuses();
    const { made, got } = await post(1024 * 1024 * 1024, null);
    const piece = Buffer.alloc(1024 * 1024);
    let sent = 0;
    const more = () => {
      while (!made.destroyed && sent < 1024) {
        sent += 1;
        if (!made.write(piece)) {
          made.once("drain", more);
          return;
        }
      }
    };
    more();
    expect((await got).body).toEqual({ code: "upload_too_large" });
    made.on("error", () => {});
    await until(() => made.destroyed);
    expect(sent).toBeLessThan(64);

    // One that sends slowly is cut off after a while.
    const slow = await post(1000, null);
    slow.made.write("part");
    expect((await slow.got).body).toEqual({ code: "upload_too_large" });
    slow.made.on("error", () => {});
    expect(slow.made.destroyed).toBe(false);
    clock.advance(LINGER_MS);
    await until(() => slow.made.destroyed);
  });

  it("starts a file that may be refused slowly, and writes no more once it is answered", async () => {
    let got = 0;
    let refuse: () => void = () => {};
    answer = (incoming, response) => {
      incoming.on("data", (piece) => {
        got += piece.length;
      });
      refuse = () =>
        response
          .writeHead(413, { connection: "close" })
          .end(JSON.stringify({ error: { code: "upload_too_large" } }));
    };
    const sent = await post(60 * 1024 * 1024, null);
    sent.made.on("error", () => {});
    sent.made.write(Buffer.alloc(8 * 1024 * 1024));
    const settle = () => new Promise((resolve) => setTimeout(resolve, 100));
    await until(() => got >= HEAD_BYTES / 2);
    await settle();
    const head = got;
    expect(head).toBeLessThan(2 * HEAD_BYTES);
    clock.advance(HEAD_STEP_MS);
    await until(() => got > head);
    await settle();
    expect(got).toBeLessThan(head + HEAD_BYTES);
    refuse();
    expect((await sent.got).body).toEqual({ code: "upload_too_large" });
    sent.made.destroy();
  });

  it("gives up a hub that takes nothing, or has all and does not answer", async () => {
    answer = () => {};
    const size = 32 * 1024 * 1024;
    const stuck = await post(size, null);
    stuck.made.end(Buffer.alloc(size));
    await until(() => seen.length === 1);
    // Until the buffers on the way are full and nothing moves.
    await new Promise((resolve) => setTimeout(resolve, 200));
    clock.advance(SILENCE_MS);
    expect((await stuck.got).body).toEqual({ code: "transfer_interrupted" });
    stuck.made.destroy();

    const mute = await post(8, "the file");
    await until(() => seen.length === 2);
    await new Promise((resolve) => setTimeout(resolve, 50));
    clock.advance(ANSWER_MS);
    expect((await mute.got).body).toEqual({ code: "transfer_interrupted" });
  });

  it("lets a slow upload run past five minutes", async () => {
    const bodies = stores();
    const { made, got } = await post(8, null);
    for (const piece of "the file") {
      made.write(piece);
      await new Promise((resolve) => setTimeout(resolve, 10));
      clock.advance(50_000);
    }
    made.end();
    expect((await got).status).toBe(200);
    expect(bodies).toEqual(["the file"]);
    expect(clock.now).toBeGreaterThan(5 * 60_000);
  });

  it("ends an upload the core drops, and keeps its slots", async () => {
    let cut = 0;
    answer = (incoming) => {
      incoming.on("aborted", () => {
        cut += 1;
      });
      incoming.resume();
    };
    for (let round = 0; round < 3; round += 1) {
      const all = [];
      for (let i = 0; i < 9; i += 1) all.push(await post(1000, null));
      for (const one of all) {
        one.got.catch(() => {});
        one.made.write("part");
      }
      await until(() => sockets.size === UPLOAD_SLOTS);
      await new Promise((resolve) => setTimeout(resolve, 50));
      for (const one of round === 1 ? [...all].reverse() : all) one.made.destroy();
      await until(() => sockets.size === 0);
      // The other hub may still count the cut ones: the next upload waits a moment.
      const next = await post(8, null);
      next.got.catch(() => {});
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(sockets.size).toBe(0);
      next.made.destroy();
      await new Promise((resolve) => setTimeout(resolve, 30));
      clock.advance(RELEASE_MS);
    }
    expect(cut).toBeGreaterThanOrEqual(3 * UPLOAD_SLOTS);
    stores();
    expect((await (await post(8, "the file")).got).status).toBe(200);
  });
});
