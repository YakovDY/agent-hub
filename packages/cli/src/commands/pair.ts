import { AdminPairingCode } from "@agent-hub/contract";
import QRCode from "qrcode";
import { adminRequest, CoreUnreachableError } from "../admin-client.ts";
import { Exit, type Io } from "../io.ts";

/**
 * `agent-hub pair`: a one-time pairing code from the core over `admin.sock`, printed with
 * its URL and a terminal QR. Needs a TTY on stdin and stdout (AD-29): without one it prints
 * no code and exits 2.
 */
export async function pairCommand(io: Io, socketPath?: string): Promise<Exit> {
  if (!io.isTty) {
    io.err("agent-hub pair: run it in a terminal (stdin and stdout must be a TTY).\n");
    return Exit.usage;
  }
  let code: AdminPairingCode;
  try {
    code = AdminPairingCode.parse(
      await adminRequest("POST", "/admin/v1/pairing-codes", socketPath ? { socketPath } : {}),
    );
  } catch (error) {
    if (error instanceof CoreUnreachableError) {
      io.err("agent-hub pair: the core is not running.\n");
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
