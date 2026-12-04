/** Local types for the calls the hub makes on `web-push` 3.6.7 (the package ships none). */
declare module "web-push" {
  export interface PushSubscription {
    endpoint: string;
    keys: { p256dh: string; auth: string };
  }

  export interface VapidDetails {
    subject: string;
    publicKey: string;
    privateKey: string;
  }

  export interface SendOptions {
    TTL?: number;
    urgency?: "very-low" | "low" | "normal" | "high";
    timeout?: number;
    vapidDetails?: VapidDetails;
    contentEncoding?: "aes128gcm" | "aesgcm";
  }

  export interface SendResult {
    statusCode: number;
  }

  /** Thrown for a non-2xx answer; it carries the endpoint, so it is never logged. */
  export interface WebPushError extends Error {
    statusCode: number;
  }

  export function generateVAPIDKeys(): { publicKey: string; privateKey: string };
  export function sendNotification(
    subscription: PushSubscription,
    payload: string | Buffer,
    options?: SendOptions,
  ): Promise<SendResult>;

  const webpush: {
    generateVAPIDKeys: typeof generateVAPIDKeys;
    sendNotification: typeof sendNotification;
  };
  export default webpush;
}
