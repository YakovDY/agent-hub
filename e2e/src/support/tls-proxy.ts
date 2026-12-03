/**
 * A stand-in for `tailscale serve` in e2e runs: a TLS-terminating proxy on 127.0.0.1 with a
 * throwaway self-signed certificate (generated per run in a temp dir with `openssl`, never
 * written outside it) that forwards HTTP and WebSocket upgrades to a dev core's API port.
 *
 * Modes (what the core sees):
 * - `A`: `Host: <remoteHost>` (Serve keeps the client's Host); the client's `X-Forwarded-Host`
 *   is dropped.
 * - `B`: `Host: 127.0.0.1:<corePort>` plus `X-Forwarded-Host: <remoteHost>` (a proxy that
 *   rewrites Host).
 * - `raw`: the client's headers pass through unchanged (tests set `Host` and `X-Forwarded-Host`
 *   themselves with `proxyRequest`).
 *
 * Clients trust the certificate as a CA (`trustProxyCa`, never `NODE_TLS_REJECT_UNAUTHORIZED=0`).
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { request as httpRequest, type IncomingHttpHeaders } from "node:http";
import {
  createServer as createHttpsServer,
  type Server as HttpsServer,
  request as httpsRequest,
} from "node:https";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import tls from "node:tls";

/** The certificate names 127.0.0.1; `Host` is test data and must not drive verification. */
function verifyLoopback(_host: string, cert: tls.PeerCertificate): Error | undefined {
  return tls.checkServerIdentity("127.0.0.1", cert);
}

export type ProxyMode = "A" | "B" | "raw";

export interface TlsProxy {
  mode: ProxyMode;
  port: number;
  /** `https://127.0.0.1:<port>`. */
  url: string;
  /** The certificate, PEM; it is its own trust anchor. */
  ca: string;
  /** Hosts the proxy presents to the core in modes A and B. */
  remoteHost: string;
  close(): Promise<void>;
}

export interface TlsProxyOptions {
  corePort: number;
  /** The remote name the core is configured with, e.g. `desk.e2e-tailnet.ts.net`. */
  remoteHost: string;
  mode: ProxyMode;
  /** One certificate for several proxies of a run (default: a new one per proxy). */
  certificate?: { cert: string; key: string };
}

/** A self-signed certificate for 127.0.0.1 (and `dnsName`) that may act as a CA; PEM strings. */
export function makeCertificate(dnsName: string): { cert: string; key: string } {
  const dir = mkdtempSync(join(tmpdir(), "ah-tls-"));
  try {
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "ec",
        "-pkeyopt",
        "ec_paramgen_curve:prime256v1",
        "-nodes",
        "-keyout",
        join(dir, "key.pem"),
        "-out",
        join(dir, "cert.pem"),
        "-days",
        "1",
        "-subj",
        "/CN=agent-hub-e2e-proxy",
        "-addext",
        `subjectAltName=IP:127.0.0.1,DNS:${dnsName}`,
        "-addext",
        "basicConstraints=critical,CA:TRUE",
      ],
      { stdio: "ignore" },
    );
    return {
      cert: readFileSync(join(dir, "cert.pem"), "utf8"),
      key: readFileSync(join(dir, "key.pem"), "utf8"),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Adds `ca` to this process's trusted roots (the global `fetch` and `WebSocket` then accept
 * the proxy). Process-wide and additive; call it once per test file.
 */
export function trustProxyCa(ca: string): void {
  tls.setDefaultCACertificates([...tls.getCACertificates("default"), ca]);
}

function forwardHeaders(
  incoming: IncomingHttpHeaders,
  options: TlsProxyOptions,
): IncomingHttpHeaders {
  if (options.mode === "raw") return { ...incoming };
  const headers: IncomingHttpHeaders = { ...incoming };
  delete headers["x-forwarded-host"];
  if (options.mode === "A") {
    headers.host = options.remoteHost;
  } else {
    headers.host = `127.0.0.1:${options.corePort}`;
    headers["x-forwarded-host"] = options.remoteHost;
  }
  return headers;
}

/** Starts the proxy; `close()` ends every connection. */
export async function startTlsProxy(options: TlsProxyOptions): Promise<TlsProxy> {
  const { cert, key } = options.certificate ?? makeCertificate(options.remoteHost);
  const sockets = new Set<Duplex>();
  const server: HttpsServer = createHttpsServer({ cert, key }, (req, res) => {
    const upstream = httpRequest(
      {
        host: "127.0.0.1",
        port: options.corePort,
        method: req.method,
        path: req.url,
        headers: forwardHeaders(req.headers, options),
      },
      (answer) => {
        res.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(res);
      },
    );
    upstream.on("error", () => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    req.pipe(upstream);
  });
  server.on("upgrade", (req, socket, head) => {
    const upstream = connect(options.corePort, "127.0.0.1");
    sockets.add(socket);
    sockets.add(upstream);
    const headers = forwardHeaders(req.headers, options);
    const lines = [`${req.method} ${req.url} HTTP/1.1`];
    for (const [name, value] of Object.entries(headers)) {
      for (const one of Array.isArray(value) ? value : [value]) {
        if (one !== undefined) lines.push(`${name}: ${one}`);
      }
    }
    upstream.write(`${lines.join("\r\n")}\r\n\r\n`);
    if (head.length > 0) upstream.write(head);
    upstream.pipe(socket);
    socket.pipe(upstream);
    const end = () => {
      socket.destroy();
      upstream.destroy();
      sockets.delete(socket);
      sockets.delete(upstream);
    };
    socket.on("error", end);
    upstream.on("error", end);
    socket.on("close", end);
    upstream.on("close", end);
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    mode: options.mode,
    port,
    url: `https://127.0.0.1:${port}`,
    ca: cert,
    remoteHost: options.remoteHost,
    close() {
      return new Promise((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      });
    },
  };
}

export interface RawAnswer {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
}

/**
 * One request to the proxy with exact headers (a `raw` proxy forwards them untouched). Unlike
 * `fetch`, it can set `Host`, `Origin` and a repeated `X-Forwarded-Host`.
 */
export function proxyRequest(
  proxy: TlsProxy,
  options: {
    method?: "GET" | "POST";
    path: string;
    headers?: Record<string, string | string[]>;
    body?: unknown;
  },
): Promise<RawAnswer> {
  return new Promise((resolve, reject) => {
    const payload = options.body === undefined ? null : JSON.stringify(options.body);
    const req = httpsRequest(
      {
        host: "127.0.0.1",
        port: proxy.port,
        method: options.method ?? "GET",
        path: options.path,
        ca: proxy.ca,
        checkServerIdentity: verifyLoopback,
        headers: {
          ...(payload === null
            ? {}
            : {
                "content-type": "application/json",
                "content-length": String(Buffer.byteLength(payload)),
              }),
          ...options.headers,
        },
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          body += chunk;
        });
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
      },
    );
    req.on("error", reject);
    req.end(payload ?? undefined);
  });
}

/** A raw WebSocket upgrade through the proxy: resolves 101 when it upgrades, else the status. */
export function proxyUpgrade(
  proxy: TlsProxy,
  headers: Record<string, string>,
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpsRequest({
      host: "127.0.0.1",
      port: proxy.port,
      path: "/api/v1/events",
      ca: proxy.ca,
      checkServerIdentity: verifyLoopback,
      headers: {
        connection: "Upgrade",
        upgrade: "websocket",
        "sec-websocket-version": "13",
        "sec-websocket-key": Buffer.alloc(16, 1).toString("base64"),
        ...headers,
      },
    });
    req.on("upgrade", (res, socket) => {
      socket.destroy();
      resolve({ status: res.statusCode ?? 0, body: "" });
    });
    req.on("response", (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => {
        body += chunk;
      });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on("error", reject);
    req.end();
  });
}
