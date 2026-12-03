/** A node-http stand-in for the hook shim: one POST to the hook ingress, abortable. */
import { request as httpRequest } from "node:http";

export interface ShimReply {
  status: number;
  body: string;
}

export function shimPost(port: number, token: string, event: string, body: unknown) {
  const text = JSON.stringify(body);
  let abort: () => void = () => {};
  const done = new Promise<ShimReply>((resolve, reject) => {
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port,
        path: `/hook/v1/${event}`,
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          // The shim's `$PPID`: a live CLI PID lets a hook create its session (H3).
          "x-agent-hub-pid": String(process.pid),
          "content-type": "application/json",
          "content-length": Buffer.byteLength(text),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () =>
          resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }),
        );
      },
    );
    req.on("error", reject);
    abort = () => req.destroy();
    req.end(text);
  });
  done.catch(() => {});
  return { done, abort: () => abort() };
}
