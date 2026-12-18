import { AdminPairingCode } from "@agent-hub/contract";
import type { Ipc } from "@agent-hub/platform/ipc";
import QRCode from "qrcode";
import {
  AdminResponseError,
  adminRequest,
  CoreUnreachableError,
  unreachableText,
} from "../admin-client.ts";
import { Exit, type Io } from "../io.ts";

/**
 * `agent-hub pair [--remote [--phone]]`: a one-time pairing code from the core over `admin.sock`, printed with
 * its URL and a terminal QR. Needs a TTY on stdin and stdout (AD-29): without one it prints
 * no code and exits 2.
 */
export async function pairCommand(
  io: Io,
  args: readonly string[] = [],
  socketPath?: string,
  ipc?: Ipc,
): Promise<Exit> {
  const flags = new Set(args);
  const unknown = args.filter((arg) => arg !== "--remote" && arg !== "--phone");
  if (
    unknown.length > 0 ||
    flags.size !== args.length ||
    (flags.has("--phone") && !flags.has("--remote"))
  ) {
    io.err("agent-hub pair: usage: agent-hub pair [--remote [--phone]]\n");
    return Exit.usage;
  }
  const remote = flags.has("--remote");
  if (!io.isTty) {
    io.err("agent-hub pair: run it in a terminal (stdin and stdout must be a TTY).\n");
    return Exit.usage;
  }
  let code: AdminPairingCode;
  try {
    code = AdminPairingCode.parse(
      await adminRequest("POST", "/admin/v1/pairing-codes", {
        ...(socketPath ? { socketPath } : {}),
        ...(ipc ? { ipc } : {}),
        ...(remote
          ? { body: { target: "remote", formFactor: flags.has("--phone") ? "phone" : "desktop" } }
          : {}),
      }),
    );
  } catch (error) {
    if (error instanceof CoreUnreachableError) {
      io.err(unreachableText("pair", error));
    } else if (error instanceof AdminResponseError && error.code === "remote_origin_unset") {
      io.err(
        "agent-hub pair: no remote origin is configured. Run `agent-hub remote set-origin <https-url>` and restart the core.\n",
      );
    } else {
      io.err(`agent-hub pair: ${error instanceof Error ? error.message : String(error)}\n`);
    }
    return Exit.error;
  }
  const qr = await QRCode.toString(code.url, { type: "terminal", small: true });
  const expires = new Date(code.expiresAt).toLocaleTimeString();
  io.out(
    [
      `Pairing code: ${code.code}`,
      `Open: ${code.url}`,
      "",
      qr.trimEnd(),
      "",
      `The code works once and expires at ${expires} (5 minutes).`,
      "",
    ].join("\n"),
  );
  return Exit.ok;
}
