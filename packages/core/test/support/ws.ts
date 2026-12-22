/** WebSocket helpers for tests against a listening test API (`createTestApi({listen: true})`). */
import { ReadyFrame } from "@agent-hub/contract";
import type { TestApi } from "./api.ts";
import { checkClose, checkFrame } from "./contract.ts";
import { DeviceClient, fetchHttp } from "./device-client.ts";

export interface Received {
  ws: WebSocket;
  frames: unknown[];
  next(predicate?: (frame: unknown) => boolean, ms?: number): Promise<unknown>;
  closed: Promise<{ code: number; reason: string; at: number }>;
}

export function connect(api: TestApi, headers?: Record<string, string>): Promise<Received> {
  // Node's own WebSocket takes headers; the DOM type does not know it.
  const options = headers ? ({ headers } as unknown as string[]) : undefined;
  const ws = new WebSocket(`ws://${api.host}/api/v1/events`, options);
  const frames: unknown[] = [];
  const waiters: Array<{ predicate: (frame: unknown) => boolean; resolve: (f: unknown) => void }> =
    [];
  ws.addEventListener("message", (event) => {
    const frame = JSON.parse(String(event.data));
    checkFrame(frame);
    frames.push(frame);
    for (const waiter of [...waiters]) {
      if (waiter.predicate(frame)) {
        waiters.splice(waiters.indexOf(waiter), 1);
        waiter.resolve(frame);
      }
    }
  });
  const closed = new Promise<{ code: number; reason: string; at: number }>((resolve) =>
    ws.addEventListener("close", (event) => {
      checkClose(event.code);
      resolve({ code: event.code, reason: event.reason, at: Date.now() });
    }),
  );
  let seen = 0;
  const next = (predicate: (frame: unknown) => boolean = () => true, ms = 2000) =>
    new Promise<unknown>((resolve, reject) => {
      const index = frames.slice(seen).findIndex(predicate);
      if (index >= 0) {
        const frame = frames[seen + index];
        seen += index + 1;
        resolve(frame);
        return;
      }
      const timer = setTimeout(() => reject(new Error("no frame in time")), ms);
      waiters.push({
        predicate,
        resolve: (frame) => {
          clearTimeout(timer);
          seen = frames.length;
          resolve(frame);
        },
      });
    });
  return new Promise((resolve, reject) => {
    ws.addEventListener("open", () => resolve({ ws, frames, next, closed }));
    ws.addEventListener("error", () => reject(new Error("socket error")));
  });
}

export async function signedIn(api: TestApi, name = "Device"): Promise<DeviceClient> {
  const client = await DeviceClient.create(fetchHttp(`http://${api.host}`));
  const code = api.auth.createPairingCode(api.port());
  await client.pair(code.code, name);
  await client.signIn();
  return client;
}

export async function authed(
  api: TestApi,
  token: string,
  resume?: { epoch: string; seq: number },
  headers?: Record<string, string>,
) {
  const socket = await connect(api, headers);
  socket.ws.send(JSON.stringify({ op: "auth", token, ...(resume ? { resume } : {}) }));
  const ready = ReadyFrame.parse(await socket.next());
  return { socket, ready };
}
