import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { decryptPush, encryptPush, makeSubscription } from "./fake-push.ts";

interface WebPushLib {
  generateVAPIDKeys(): { publicKey: string; privateKey: string };
  generateRequestDetails(
    subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
    payload: string,
    options: Record<string, unknown>,
  ): { body: Buffer; headers: Record<string, string | number> };
}

describe("fake push decryptor", () => {
  it("decrypts what the web-push library builds, to the padded plaintext", () => {
    const webpush = createRequire(import.meta.url)("web-push") as WebPushLib;
    const subscription = makeSubscription("https://127.0.0.1:1/x");
    const text = '{"v":1,"t":"attention","id":"att_X"}'.padEnd(128, " ");
    const details = webpush.generateRequestDetails(
      { endpoint: subscription.endpoint, keys: subscription.keys },
      text,
      {
        TTL: 3600,
        urgency: "high",
        vapidDetails: { subject: "mailto:a@localhost.invalid", ...webpush.generateVAPIDKeys() },
      },
    );
    expect(details.body.length).toBe(231);
    expect(details.headers["Content-Length"]).toBe(231);
    expect(decryptPush(details.body, subscription).toString()).toBe(text);
  });

  it("round-trips an RFC 8291 body and strips the delimiter", () => {
    const subscription = makeSubscription("https://127.0.0.1:1/x");
    const text = Buffer.from('{"v":1}'.padEnd(128, " "));
    const body = encryptPush(text, subscription);
    expect(body.length).toBe(86 + 128 + 1 + 16);
    expect(decryptPush(body, subscription)).toEqual(text);
  });

  it("refuses a body for another subscription", () => {
    const body = encryptPush(Buffer.from("hello"), makeSubscription("https://127.0.0.1:1/a"));
    expect(() => decryptPush(body, makeSubscription("https://127.0.0.1:1/b"))).toThrow();
  });
});
