import {
  CommandNames,
  PushKey,
  PushSubscribeAccepted,
  type PushSubscriptionIn,
  PushTestAccepted,
  PushUnsubscribeAccepted,
} from "@agent-hub/contract";
import { requestJson, sendCommand } from "./client.ts";

/** `GET /api/v1/push/key`: the hub's VAPID public key (base64url) for `PushManager.subscribe`. */
export async function fetchPushKey(token: string): Promise<string> {
  const { vapidPublicKey } = await requestJson("/api/v1/push/key", { token, schema: PushKey });
  return vapidPublicKey;
}

/** `push.subscribe`: the core keeps this browser's subscription for this device. */
export async function pushSubscribe(
  token: string,
  subscription: PushSubscriptionIn,
): Promise<void> {
  await sendCommand(
    CommandNames.pushSubscribe,
    { subscription },
    { token, schema: PushSubscribeAccepted },
  );
}

/** `push.unsubscribe`: the core deletes this device's subscription. */
export async function pushUnsubscribe(token: string): Promise<void> {
  await sendCommand(CommandNames.pushUnsubscribe, {}, { token, schema: PushUnsubscribeAccepted });
}

/** `push.test`: one test alert to this device; true when the push service accepted it. */
export async function pushTest(token: string): Promise<boolean> {
  const { result } = await sendCommand(
    CommandNames.pushTest,
    {},
    { token, schema: PushTestAccepted, timeoutMs: 20_000 },
  );
  return result.delivered;
}
