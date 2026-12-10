import { describe, expect, it } from "vitest";
import { subscriptionFor } from "../../../test/support/push.ts";
import { endpointProblem, hostAllowed, keysProblem } from "./endpoint.ts";

const HOSTS = [
  "fcm.googleapis.com",
  "updates.push.services.mozilla.com",
  "*.notify.windows.com",
  "web.push.apple.com",
];

describe("hostAllowed", () => {
  it("matches exact hosts and wildcard subdomains only", () => {
    expect(hostAllowed("fcm.googleapis.com", HOSTS)).toBe(true);
    expect(hostAllowed("FCM.googleapis.com", HOSTS)).toBe(true);
    expect(hostAllowed("db5.notify.windows.com", HOSTS)).toBe(true);
    expect(hostAllowed("notify.windows.com", HOSTS)).toBe(false);
    expect(hostAllowed("evilnotify.windows.com", HOSTS)).toBe(false);
    expect(hostAllowed("fcm.googleapis.com.evil.test", HOSTS)).toBe(false);
    expect(hostAllowed("127.0.0.1", HOSTS)).toBe(false);
    expect(hostAllowed("127.0.0.1", [...HOSTS, "127.0.0.1"])).toBe(true);
  });
});

describe("endpointProblem", () => {
  it("accepts an https endpoint on an allowed host", () => {
    expect(endpointProblem("https://fcm.googleapis.com/fcm/send/abc", HOSTS)).toBeNull();
  });

  it("refuses scheme, host, user info, length and garbage without echoing the endpoint", () => {
    const cases: Array<[string, string]> = [
      ["https://192.168.1.10/", "host"],
      ["http://fcm.googleapis.com/x", "scheme"],
      ["https://u:p@fcm.googleapis.com/x", "user info"],
      [`https://fcm.googleapis.com/${"a".repeat(2048)}`, "length"],
      ["", "length"],
      ["nope", "not a URL"],
      [`https://${"a.".repeat(125)}notify.windows.com/`, "host"],
      ["https://evil.test@fcm.googleapis.com/x", "user info"],
    ];
    for (const [endpoint, reason] of cases) {
      expect(endpointProblem(endpoint, HOSTS)).toBe(reason);
    }
  });

  it("refuses spellings that new URL and url.parse read differently (host allowlist bypass)", () => {
    for (const endpoint of [
      "https://192.168.1.10%2Enotify.windows.com/",
      "https://192.168.1.10\\@fcm.googleapis.com/",
      "https://evil.test@fcm.googleapis.com/x",
      "https://fcm.googleapis.com\t.evil.test/x",
      "https://fcm.googleapis.com\n/x",
      "https://fcm.googleapis.com /x",
      " https://fcm.googleapis.com/x",
      "https://fcm.googleapis.com",
    ]) {
      expect(endpointProblem(endpoint, HOSTS), JSON.stringify(endpoint)).not.toBeNull();
    }
  });
});

describe("keysProblem", () => {
  it("accepts real keys and refuses a short point, a short secret and bad characters", () => {
    const { keys } = subscriptionFor("https://x.test/");
    expect(keysProblem(keys)).toBeNull();
    expect(keysProblem({ ...keys, p256dh: "AAAA" })).toBe("p256dh");
    expect(keysProblem({ ...keys, auth: "AAAA" })).toBe("auth");
    expect(keysProblem({ ...keys, auth: "a b!" })).toBe("keys");
  });
});
