/**
 * FB-83 R6: the file routes for a session of another computer. The plugin is a stand-in on a
 * real loopback socket that may answer anything; the type, the name and every header are
 * decided here. Requests go over a real socket.
 */
import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { BYTES_TICKET_HEADER, type OpArgs } from "@agent-hub/contract/provider/v2";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MachineFiles } from "../../src/domain/machine-bytes.ts";
import { createLogger } from "../../src/log.ts";
import { createTestApi, pairedDevice, type TestApi } from "../support/api.ts";

const SID = "pc:s1";
const ART = "art_01J9Z3K5V7X8Y9Z0A1B2C3D4E5";
const UPL = "upl_01J9Z3K5V7X8Y9Z0A1B2C3D4E5";
const TICKET = "t".repeat(43);
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
const artifact = (relativePath: string) => ({
  artifactId: ART,
  sessionId: "s1",
  projectId: "prj_there",
  path: `C:\\work\\shop\\${relativePath}`,
  relativePath,
  title: "MARK-TITLE",
  note: null,
  mime: "image/png",
  size: 4,
  sha256: "00",
  sharedAt: "2026-12-22T10:00:00.000Z",
  toolUseId: "tool-1",
  state: "ok" as const,
});

describe("files of another computer (FB-83 R6)", () => {
  let api: TestApi;
  let plugin: ReturnType<typeof createServer>;
  let answer: (request: IncomingMessage, response: ServerResponse) => void;
  let opened: OpArgs<"bytes.open">[];
  let listed: ReturnType<typeof artifact>[];
  let origin: string;
  let token: string;
  const logs: string[] = [];

  const serve = (body: Buffer | string, headers: Record<string, string> = {}) => {
    answer = (_request, response) => {
      response.writeHead(200, {
        "content-length": Buffer.byteLength(body),
        "content-type": "text/html",
        "set-cookie": "a=b",
        "content-disposition": "inline",
        ...headers,
      });
      response.end(body);
    };
  };
  const refuse = (code: string) => {
    answer = (_request, response) => void response.writeHead(502).end(JSON.stringify({ code }));
  };
  const get = (path: string, method = "GET") =>
    fetch(`${origin}${path}`, { method, headers: { authorization: `Bearer ${token}` } });
  const codeOf = async (response: Response) => {
    const body = (await response.json()) as { error: { code: string } };
    return [response.status, body.error.code];
  };

  beforeEach(async () => {
    opened = [];
    listed = [artifact("docs\\a.png")];
    serve("x");
    plugin = createServer((request, response) => {
      expect(request.headers[BYTES_TICKET_HEADER]).toBe(TICKET);
      answer(request, response);
    });
    await new Promise<void>((resolve) => plugin.listen(0, "127.0.0.1", resolve));
    const port = (plugin.address() as { port: number }).port;
    const machineFiles = new MachineFiles({
      gateway: {
        async call(_target, op, args) {
          if (op === "artifacts.list") return { items: listed } as never;
          opened.push(args as OpArgs<"bytes.open">);
          return { port, ticket: TICKET } as never;
        },
      },
      ownerOfSession: (id) => (id.startsWith("pc:") ? "pc" : null),
      ownerOfProject: (id) => (id === "prj_far" ? "pc" : null),
      projectOfSession: () => "prj_far",
      maxBytes: 1000,
      // Long enough that a loaded computer is not taken for a silent browser.
      idleMs: 1500,
      log: createLogger({
        dir: null,
        mirrorToStderr: true,
        stderr: (line) => void logs.push(line),
      }),
    });
    api = await createTestApi({ listen: true, machineFiles });
    token = (await pairedDevice(api)).token ?? "";
    origin = `http://${api.host}`;
  });
  afterEach(async () => {
    await api.close();
    plugin.closeAllConnections();
    await new Promise((resolve) => plugin.close(resolve));
  });

  const file = (path: string) => `/api/v1/sessions/${SID}/file?path=${encodeURIComponent(path)}`;

  it("decides the type and the headers of a mentioned file by its name", async () => {
    serve("<script>alert(1)</script>");
    for (const [path, type, disposition] of [
      ["C:\\work\\shop\\page.html", "text/plain; charset=utf-8", null],
      [
        "C:\\work\\shop\\logo.svg",
        "application/octet-stream",
        "attachment; filename*=UTF-8''logo.svg",
      ],
      ["/srv/a b/notes.md", "text/markdown; charset=utf-8", null],
    ] as const) {
      const response = await get(file(path));
      expect(response.status).toBe(200);
      expect(await response.text()).toBe("<script>alert(1)</script>");
      expect(Object.fromEntries(response.headers)).toMatchObject({
        "content-type": type,
        "content-security-policy": "sandbox; default-src 'none'",
        "x-content-type-options": "nosniff",
        "cache-control": "no-store",
        "content-length": "25",
      });
      expect(response.headers.get("content-disposition")).toBe(disposition);
      expect(response.headers.get("set-cookie")).toBeNull();
    }
    expect(opened[0]).toEqual({ kind: "file", sessionId: SID, path: "C:\\work\\shop\\page.html" });
  });

  it("names a download from the path, without control or direction characters", async () => {
    const path = `C:\\x\\a\u202Egnp.exe\r\nX-Evil: 1\uD800.bin`;
    const response = await get(`${file("")}${encodeURIComponent(path.toWellFormed())}&download=1`);
    expect(response.status).toBe(200);
    const disposition = response.headers.get("content-disposition") ?? "";
    expect(disposition).toMatch(/^attachment; filename\*=UTF-8''agnp\.exeX-Evil_%201_\.bin$/);
    expect(response.headers.get("x-evil")).toBeNull();
  });

  it("serves a shared file only when this session lists it", async () => {
    serve(PNG, { "x-agent-hub-changed": "1" });
    const response = await get(`/api/v1/artifacts/${ART}/content?sessionId=${SID}`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("x-agent-hub-changed")).toBe("1");
    expect(Buffer.from(await response.arrayBuffer())).toEqual(PNG);

    listed = [];
    const other = await get(`/api/v1/artifacts/${ART}/content?sessionId=${SID}`);
    expect(await codeOf(other)).toEqual([404, "artifact_not_found"]);
    expect(opened).toHaveLength(1);
  });

  it("lists shared files in this hub's ids, with its own media types", async () => {
    listed = [artifact("docs\\page.html"), artifact("run.svg")];
    const response = await get(`/api/v1/sessions/${SID}/artifacts`);
    expect(await response.json()).toMatchObject({
      items: [
        { sessionId: SID, projectId: "prj_far", mime: "text/plain" },
        { mime: "application/octet-stream" },
      ],
    });
  });

  it("gives a thumbnail only for what begins as an image", async () => {
    const thumbnail = () => get(`/api/v1/uploads/${UPL}/content?sessionId=${SID}`);
    const png = Buffer.concat([PNG, Buffer.alloc(9000, 7)]);
    serve(png);
    const bigger = await get(`/api/v1/uploads/${UPL}/content?projectId=prj_far`);
    expect(bigger.headers.get("content-type")).toBe("image/png");
    expect(Buffer.from(await bigger.arrayBuffer()).equals(png)).toBe(true);
    expect(opened.at(-1)).toEqual({ kind: "uploadContent", uploadId: UPL });

    serve("<html><script>alert(1)</script></html>");
    expect(await codeOf(await thumbnail())).toEqual([404, "upload_not_found"]);
    serve("<svg xmlns='http://www.w3.org/2000/svg'/>", { "content-type": "image/png" });
    expect(await codeOf(await thumbnail())).toEqual([404, "upload_not_found"]);
    // Without a session or a project of that computer this hub looks only in its own store.
    const before = opened.length;
    expect(await codeOf(await get(`/api/v1/uploads/${UPL}/content`))).toEqual([
      404,
      "upload_not_found",
    ]);
    expect(opened).toHaveLength(before);
  });

  it("refuses a file above its own limit, and answers the plugin's codes", async () => {
    serve(Buffer.alloc(1001));
    expect(await codeOf(await get(file("a.bin")))).toEqual([413, "artifact_too_large"]);
    for (const [code, status] of [
      ["machine_unreachable", 502],
      ["transfer_interrupted", 502],
      ["machine_outdated", 409],
      ["file_not_found", 404],
      ["rate_limited", 429],
    ] as const) {
      refuse(code);
      expect(await codeOf(await get(file("a.bin")))).toEqual([status, code]);
    }
    refuse("MARK-CODE");
    expect(await codeOf(await get(file("a.bin")))).toEqual([502, "channel_failed"]);
  });

  it("breaks a cut download, so that it never looks complete", async () => {
    answer = (_request, response) => {
      response.writeHead(200, { "content-length": 100 });
      response.write("only this");
      setTimeout(() => response.socket?.destroy(), 30);
    };
    const response = await get(file("a.bin"));
    expect(response.status).toBe(200);
    await expect(response.arrayBuffer()).rejects.toThrow();
  });

  it("leaves no socket open after HEAD or a reader that left", async () => {
    let open = 0;
    plugin.on("connection", (socket) => {
      open += 1;
      socket.on("close", () => {
        open -= 1;
      });
    });
    const closed = async () => {
      const end = Date.now() + 3000;
      while (open > 0 && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
      return open;
    };
    answer = (_request, response) => {
      response.writeHead(200, { "content-length": 500 });
      response.write("half");
    };
    const head = await get(file("a.bin"), "HEAD");
    expect([head.status, head.headers.get("content-length")]).toEqual([200, "500"]);
    expect(await closed()).toBe(0);

    const leave = new AbortController();
    const response = await fetch(`${origin}${file("a.bin")}`, {
      headers: { authorization: `Bearer ${token}` },
      signal: leave.signal,
    });
    await response.body?.getReader().read();
    leave.abort();
    expect(await closed()).toBe(0);

    // Gone before the other computer answered at all.
    answer = () => {};
    const early = new AbortController();
    const pending = fetch(`${origin}${file("a.bin")}`, {
      headers: { authorization: `Bearer ${token}` },
      signal: early.signal,
    }).catch(() => null);
    await new Promise((resolve) => setTimeout(resolve, 100));
    early.abort();
    await pending;
    expect(await closed()).toBe(0);
  });

  const stored = {
    uploadId: UPL,
    name: "..\\evil\u202Egnp.sh",
    kind: "text",
    mime: "text/html\r\nx: 1",
    bytes: 8,
    sessionId: "s1",
    expiresAt: "2026-12-23T10:00:00.000Z",
  };
  /** The plugin takes the whole body and answers with `value`. */
  const takes = (value: unknown = stored) => {
    const bodies: string[] = [];
    answer = (request, response) => {
      let text = "";
      request.on("data", (piece) => {
        text += piece;
      });
      request.on("end", () => {
        bodies.push(text);
        response.writeHead(200).end(JSON.stringify(value));
      });
    };
    return bodies;
  };
  const post = (query: string, body: string) =>
    fetch(`${origin}/api/v1/uploads${query}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "x-upload-name": "MARK-NAME%20a.txt" },
      body,
    });

  it("passes an upload on and trusts nothing of the answer", async () => {
    const bodies = takes();
    const response = await post(`?sessionId=${SID}`, "the file");
    expect([response.status, await response.json()]).toEqual([
      201,
      { ...stored, name: "evilgnp.sh", mime: "application/octet-stream", sessionId: SID },
    ]);
    expect(bodies).toEqual(["the file"]);
    expect(opened).toEqual([
      { kind: "upload", name: "MARK-NAME a.txt", length: 8, sessionId: SID },
    ]);
    // Staged on the project's computer.
    takes({ ...stored, sessionId: null });
    expect((await (await post("?projectId=prj_far", "the file")).json()).sessionId).toBeNull();
    expect(opened.at(-1)).toEqual({ kind: "upload", name: "MARK-NAME a.txt", length: 8 });
    expect(await codeOf(await post("?projectId=prj_none", "x"))).toEqual([
      404,
      "project_not_found",
    ]);

    takes({ ...stored, bytes: 3 });
    expect(await codeOf(await post(`?sessionId=${SID}`, "the file"))).toEqual([
      502,
      "channel_failed",
    ]);
    refuse("upload_quota");
    expect(await codeOf(await post(`?sessionId=${SID}`, "the file"))).toEqual([
      507,
      "upload_quota",
    ]);
    expect(logs.join("")).not.toMatch(/MARK-|evil/);
  });

  /** An upload the test writes by hand, for what `fetch` does not send. */
  const raw = (headers: Record<string, string | number>) => {
    const made = httpRequest(`${origin}/api/v1/uploads?sessionId=${SID}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, ...headers },
    });
    const got = new Promise<[number, string]>((resolve, reject) => {
      made.on("error", reject);
      made.on("response", (response) => {
        let text = "";
        response.on("data", (piece) => {
          text += piece;
        });
        response.on("end", () => resolve([response.statusCode ?? 0, JSON.parse(text).error.code]));
      });
    });
    return { made, got };
  };

  it("refuses too large or unmeasured before it dials", async () => {
    const huge = raw({ "content-length": 200 * 1024 * 1024 + 1 });
    huge.made.flushHeaders();
    expect(await huge.got).toEqual([413, "upload_too_large"]);
    const chunked = raw({ "transfer-encoding": "chunked" });
    chunked.made.write("x");
    expect(await chunked.got).toEqual([411, "length_required"]);
    huge.made.destroy();
    chunked.made.destroy();
    expect(opened).toEqual([]);
  });

  it("gives up a browser that sends nothing, and drops the other side", async () => {
    let cut = false;
    answer = (request) => {
      request.on("aborted", () => {
        cut = true;
      });
      request.resume();
    };
    const silent = raw({ "content-length": 100 });
    silent.made.write("part");
    expect(await silent.got).toEqual([408, "bad_request"]);
    silent.made.destroy();
    const end = Date.now() + 3000;
    while (!cut && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
    expect(cut).toBe(true);
  });

  it("logs no name, path or title", async () => {
    serve("x");
    await (await get(file("C:\\MARK-DIR\\MARK-NAME.txt"))).arrayBuffer();
    await get(`/api/v1/sessions/${SID}/artifacts`);
    const text = logs.join("");
    expect(text).toContain("machine_transfer");
    expect(text).not.toMatch(/MARK-|tttttttt/);
  });
});
