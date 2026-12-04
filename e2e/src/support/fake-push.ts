/**
 * A stand-in for the browsers' push services in e2e runs (E06 story 3, AD-81): an HTTPS server
 * on 127.0.0.1 with a per-run self-signed certificate that records every request the core's real
 * sender makes, answers with a status a test sets per endpoint path (default 201), and a test
 * subscription (a P-256 key pair and an auth secret, as a browser holds them).
 *
 * `decryptPush` is written against RFC 8188 and RFC 8291 with `node:crypto` only, independently
 * of the `web-push` library the core uses.
 */
import { createCipheriv, createDecipheriv, createECDH, hkdfSync, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";

export interface CapturedPush {
  method: string;
  path: string;
  /** Header names as the core sent them (lower-cased by Node), values as strings. */
  headers: Record<string, string>;
  /** Header names in the order received, with their original spelling. */
  rawHeaders: string[];
  body: Buffer;
  /** `Date.now()` when the request ended. */
  at: number;
}

export interface FakePush {
  port: number;
  /** `https://127.0.0.1:<port>`. */
  origin: string;
  requests: CapturedPush[];
  /** The status to answer for an endpoint path (default 201). */
  statuses: Map<string, number>;
  close(): Promise<void>;
}

export async function startFakePush(certificate: { cert: string; key: string }): Promise<FakePush> {
  const requests: CapturedPush[] = [];
  const statuses = new Map<string, number>();
  const server: Server = createServer(certificate, (req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const path = req.url ?? "";
      requests.push({
        method: req.method ?? "",
        path,
        headers: Object.fromEntries(
          Object.entries(req.headers).map(([name, value]) => [name, String(value)]),
        ),
        rawHeaders: req.rawHeaders,
        body: Buffer.concat(chunks),
        at: Date.now(),
      });
      res.writeHead(statuses.get(path) ?? 201);
      res.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    port,
    origin: `https://127.0.0.1:${port}`,
    requests,
    statuses,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/** What a browser holds for a subscription: its key pair and the auth secret. */
export interface TestSubscription {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  /** Private half of the p256dh key, for decrypting. */
  privateKey: Buffer;
  publicKey: Buffer;
  authSecret: Buffer;
}

export function makeSubscription(endpoint: string): TestSubscription {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const authSecret = randomBytes(16);
  const publicKey = ecdh.getPublicKey();
  return {
    endpoint,
    keys: { p256dh: publicKey.toString("base64url"), auth: authSecret.toString("base64url") },
    privateKey: ecdh.getPrivateKey(),
    publicKey,
    authSecret,
  };
}

/** The `{endpoint, keys}` a client sends to `push.subscribe`. */
export function subscriptionBody(subscription: TestSubscription) {
  return { endpoint: subscription.endpoint, keys: subscription.keys };
}

/** Decrypts an aes128gcm Web Push body (RFC 8291) to its plaintext bytes, padding included. */
export function decryptPush(body: Buffer, subscription: TestSubscription): Buffer {
  const salt = body.subarray(0, 16);
  const recordSize = body.readUInt32BE(16);
  const keyIdLength = body.readUInt8(20);
  const senderPublic = body.subarray(21, 21 + keyIdLength);
  const records = body.subarray(21 + keyIdLength);
  if (records.length > recordSize) throw new Error("more than one record");

  const ecdh = createECDH("prime256v1");
  ecdh.setPrivateKey(subscription.privateKey);
  const shared = ecdh.computeSecret(senderPublic);
  const keyInfo = Buffer.concat([
    Buffer.from("WebPush: info\0"),
    subscription.publicKey,
    senderPublic,
  ]);
  const ikm = Buffer.from(hkdfSync("sha256", shared, subscription.authSecret, keyInfo, 32));
  const key = Buffer.from(hkdfSync("sha256", ikm, salt, "Content-Encoding: aes128gcm\0", 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, "Content-Encoding: nonce\0", 12));

  const decipher = createDecipheriv("aes-128-gcm", key, nonce);
  decipher.setAuthTag(records.subarray(records.length - 16));
  const padded = Buffer.concat([
    decipher.update(records.subarray(0, records.length - 16)),
    decipher.final(),
  ]);
  // The last record ends with 0x02 and optional zero padding after the data.
  let end = padded.length;
  while (end > 0 && padded[end - 1] === 0) end -= 1;
  if (padded[end - 1] !== 2) throw new Error("bad padding delimiter");
  return padded.subarray(0, end - 1);
}

/** Test helper for the decryptor itself: encrypts like a sender (RFC 8291) with a fixed record. */
export function encryptPush(plaintext: Buffer, subscription: TestSubscription): Buffer {
  const sender = createECDH("prime256v1");
  sender.generateKeys();
  const senderPublic = sender.getPublicKey();
  const salt = randomBytes(16);
  const shared = sender.computeSecret(subscription.publicKey);
  const keyInfo = Buffer.concat([
    Buffer.from("WebPush: info\0"),
    subscription.publicKey,
    senderPublic,
  ]);
  const ikm = Buffer.from(hkdfSync("sha256", shared, subscription.authSecret, keyInfo, 32));
  const key = Buffer.from(hkdfSync("sha256", ikm, salt, "Content-Encoding: aes128gcm\0", 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, "Content-Encoding: nonce\0", 12));
  const cipher = createCipheriv("aes-128-gcm", key, nonce);
  const sealed = Buffer.concat([
    cipher.update(Buffer.concat([plaintext, Buffer.from([2])])),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  const header = Buffer.alloc(21);
  salt.copy(header, 0);
  header.writeUInt32BE(4096, 16);
  header.writeUInt8(senderPublic.length, 20);
  return Buffer.concat([header, senderPublic, sealed]);
}
