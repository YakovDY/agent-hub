/** Checked by `tsc` only (`npm run typecheck`): the calls follow `ROUTES` and `COMMANDS`. */
import type { Attention, Meta, Project } from "@agent-hub/contract";
import type { Hub } from "../src/index.ts";

export async function typed(hub: Hub) {
  const meta: Meta = await hub.request("GET /api/meta");
  const attention: Attention = await hub.request("GET /api/v1/attention/:attentionId", {
    params: { attentionId: "att_1" },
  });
  await hub.request("GET /api/v1/snapshot");
  await hub.request("GET /api/v1/projects/:projectId/history", {
    params: { projectId: "p" },
    query: { limit: "5" },
  });
  const nothing: undefined = await hub.request("DELETE /api/v1/uploads/:uploadId", {
    params: { uploadId: "upl_1" },
  });
  const bytes: Response = await hub.request("GET /api/v1/uploads/:uploadId/content", {
    params: { uploadId: "upl_1" },
  });
  const registered = await hub.command("projects.register", { path: "/x" });
  const project: Project = registered.result.project;
  await hub.command("devices.createPairingCode");
  await hub.command("sessions.sendMessage", { sessionId: "s", text: "t" }, { commandId: "cmd_1" });

  // @ts-expect-error a route that does not exist
  await hub.request("GET /api/v1/nothing");
  // @ts-expect-error the path value is required
  await hub.request("GET /api/v1/attention/:attentionId");
  await hub.request("GET /api/v1/projects/:projectId/history", {
    params: { projectId: "p" },
    // @ts-expect-error query values are strings
    query: { limit: 5 },
  });
  // @ts-expect-error the socket is not a request
  await hub.request("GET /api/v1/events");
  // @ts-expect-error a command that does not exist
  await hub.command("sessions.explode", {});
  // @ts-expect-error the session is required
  await hub.command("sessions.sendMessage", { text: "t" });
  // @ts-expect-error the input is required
  await hub.command("sessions.sendMessage");

  return { meta, attention, nothing, bytes, project };
}
