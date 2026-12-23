/**
 * What the fields that are not obvious mean, for `openapi.json` and the reference. A key is
 * `<schema>` or `<schema>.<field>[.<field>]` (arrays and nullable values are walked through);
 * `<command name>.<field>` is a field of that command's body. A test fails for a key that names
 * nothing, so the notes cannot outlive their fields.
 */
export const FIELD_NOTES: Readonly<Record<string, string>> = {
  Time: "UTC time with milliseconds.",
  CommandId: "`cmd_` and a ULID you make for each new command; keep it to ask what became of it.",

  Meta: "What the hub is, without signing in.",
  "Meta.minClientVersion": "Clients older than this may not work with the core.",
  "Meta.epoch": "New on every start of the core; event numbers belong to one epoch.",
  "Meta.remoteOrigin": "The address other devices use; null when there is none.",
  "Meta.features": "What the core can do beyond v1. Test for these, not for versions.",
  "Meta.os": "The system the core runs on; `wsl` has Linux paths.",

  "PairRequestCreate.commit": "SHA-256 of the requester's own nonce, base64url.",
  "PairRequestProof.clientNonce": "The nonce whose hash was sent as `commit`.",
  "PairRequestCreate.role": "Always `core`.",
  "PairRequest.name": "Shown in the list of devices, 1 to 64 characters.",
  "PairRequest.code": "The pairing code, with or without the dash, in any case.",
  "PairRequest.publicKey": "Your ECDSA P-256 public key as WebCrypto exports it.",
  "PairRequest.role": "Default `person`. `core` is for another hub and only takes rights away.",
  "AuthTokenRequest.signature":
    "ECDSA P-256 with SHA-256 over `agent-hub/v1/auth\\n<deviceId>\\n<nonce>` (UTF-8), r||s, base64url.",
  "AuthTokenResponse.token": "Send as `Authorization: Bearer <token>`.",

  Device: "A paired browser, app or hub.",
  "Device.current": "True for the calling device; always false in events.",
  "Device.kind": "`desk`: paired on the computer itself; `remote`: another computer; `phone`.",
  "Device.push": "Whether the hub holds a notification subscription for it.",
  "Device.rights": "Rights beyond the role (`projects`).",
  "PairingCode.url": "The pairing page of the standard interface with the code in it.",

  Snapshot: "The whole state at one moment.",
  "Snapshot.seq": "The last event already folded in; resume the socket from it.",
  "Snapshot.attention": "Open requests, oldest first, summaries only.",
  "Snapshot.providers": "The kinds of agent connected. Hide what a provider cannot do.",
  "Snapshot.core.coreId": "Stable for the life of the hub's database.",
  "Snapshot.core.reconciledAt": "When the hub last re-read its sources.",

  Project: "A folder registered with the hub.",
  "Project.rootPath": "The folder's real path on the computer that owns the project.",
  "Project.color": "For telling projects apart; an interface may ignore it.",
  "Project.shape": "The figure on the meadow view; an interface may ignore it.",
  "Project.active": "False: no notifications.",
  "Project.ignoredFolders": "Subfolders whose sessions are not listed.",
  "Project.sleepSweepMs": "Asleep sessions leave the list after this long; null: never.",
  "Project.groupAsleep": "Show the asleep sessions as one group.",
  "Project.provider": "Set for a project of another computer: its `Machine.id`.",

  Session: "One agent conversation, running or recent.",
  "Session.sessionId": "Its identity. Sessions of another computer carry a `<machine>:` prefix.",
  "Session.provider": "The kind of agent; absent means `claude`.",
  "Session.cwd": "The real path of the folder the agent works in.",
  "Session.pid": "The process, when one runs it.",
  "Session.backgroundState": "`working`, `blocked`, `done`, `failed`, `stopped`; open list.",
  "Session.artifactCount": "Files the session shared.",
  "Session.title": "Show this; when null use the project's name and part of the id.",
  "Session.hubTitle": "The title the user gave in the hub, if any.",
  "Session.relativeCwd": "Folder inside the project; empty at the root.",
  "Session.origin":
    "Where it was started: `hub`, an IDE (`plugin`), a terminal (`cli`), `background`.",
  "Session.holder": "Who holds it now: `host` is the hub, `plugin` an IDE.",
  "Session.state":
    "`working`, `waiting` for the user, `idle` after a turn, `asleep` (no process, can be continued), `ended`.",
  "Session.waitingFor": "What it waits for when `state` is `waiting`; open list.",
  "Session.activity": "What the agent does right now.",
  "Session.activity.tool": "The tool of the open call.",
  "Session.live": "A process runs it.",
  "Session.backgroundId": "Short id of a background session.",
  "Session.steer": "What can be done with it now; enable controls from this alone.",
  "Session.warning": "`continued_in_hub` or `second_writer`; show unknown values as a warning.",
  "Session.alert":
    "`turn_error`, `signed_out` or `account_problem`; show unknown values as `turn_error`.",
  "Session.attentionCount": "Open permission requests and questions.",
  "Session.unseenTurnEndAt":
    "When the last answer ended if the user has not seen it; clear it with `sessions.markSeen`.",
  "Session.toolErrorAt": "The latest failed tool call of the running session.",
  "Session.backgroundTasks": "Work that will wake an idle session.",
  "Session.context": "How full the context window is.",

  SteerCapabilities: "What can be done with a session right now.",
  "SteerCapabilities.takeOver":
    "`sessions.continue` with `takeOver: true` can move it into the hub.",
  "SteerCapabilities.reason": "Why `message` and `interrupt` are false; open list.",
  "SteerCapabilities.settingsReason": "Why `model` and `effort` are false; open list.",

  ConversationItem: "One piece of a conversation: a text, a tool call, a result, a notice.",
  "ConversationItem.itemId": "Stable across reads; drop repeated items by it.",
  "ConversationItem.kind": "Which of the fields below is filled. Show unknown kinds neutrally.",
  "ConversationItem.cut": "Something was shortened to the size limits.",
  "ConversationItem.text": "Markdown written by the user or the agent. Never render it as HTML.",
  "ConversationItem.statusAsk": "A fixed status question the hub sent; usually hidden.",
  "ConversationItem.peer": "Sent by another agent; usually hidden.",
  "ConversationItem.update": "A short progress note; show it muted.",
  "ConversationPage.items": "In the order they happened.",
  "ConversationPage.truncated":
    "Only this: some item on the page was cut to the size limits (that item has `cut: true`). Unrelated to missing history: see `olderCursor` and `historyStartsAt`.",
  "ConversationPage.historyStartsAt":
    "Earlier history is known to be missing and cannot be read; the oldest readable item is from this time. Only on the page that reaches it. Absent: complete, or not known.",
  "ConversationItem.author":
    "`user_text` only: `person`, `system` (injected by the agent program or the hub) or `agent`. Null: cannot be told; absent: not said (an older hub or plugin). Neither means a person.",
  "Session.createdAt":
    "When the conversation was first started; a resume does not change it (`startedAt` is the current run). Null or absent: not known.",
  "ConversationPage.olderCursor": "Pass as `before` for the previous page; null at the start.",
  "ConversationPage.headItemId": "The last item at read time (newest page only).",
  "ConversationPage.session": "The session's project and title, also when it is not on the list.",
  "ConversationPage.reset": "With `after`: the items are the newest page, not a continuation.",

  CommandOutcomeResult:
    "`done`: the command answered. `running`: ask again. `never`: it did not run and never will. `unknown`: nobody can tell.",
  "CommandOutcomeResult.response":
    'The command\'s own answer: `{commandId, status: "accepted", result}`, or the refusal `{commandId, status: "rejected", error}`.',
  "CommandOutcomeResult.httpStatus": "The status the command itself was answered with.",

  AttentionSummary: "A permission request or question, without its content.",
  "AttentionSummary.state": "`open` until answered or gone.",
  "AttentionSummary.channel": "How an answer from the hub would travel; `none`: it cannot.",
  "AttentionSummary.answerable": "Show Allow and Deny only when true.",
  "AttentionSummary.answerAt": "Where the user can answer when the hub cannot.",
  "AttentionSummary.answerAtCode": "A key of the provider's `texts` saying where to answer.",
  AttentionDetail: "What is asked. All of it was written by an agent: show it as plain text.",
  "AttentionDetail.title":
    "The agent's own short wording of what it wants, when it gives one; often null. Show it above `inputText`, never instead of it.",
  "AttentionDetail.description":
    "The agent's own further explanation, when it gives one; often null. What really happens is `inputText`.",
  "AttentionDetail.suggestions": "Offers to allow this for the rest of the session.",
  "attention.answer.behavior": "`allow` or `deny`.",
  "attention.answer.message": "Told to the agent when denying.",
  "attention.answer.answers": "For a question: the question's text to the chosen or typed answer.",
  "attention.answer.suggestionId": "With `allow`: one of `AttentionDetail.suggestions`.",

  "SubagentSummary.shape": "Whether the parent waits for it (`foreground`) or not.",
  "SubagentSummary.state": "`running`, `silent`, `status_asked`, `flagged_stuck` or `finished`.",
  "SubagentSummary.longRunning": "It runs for an unusually long time.",
  "SubagentSummary.lastSignAt": "The last sign of life.",
  "SubagentSummary.episode": "The current or last stretch of silence.",
  "SubagentSummary.ask": "Whether `subagents.askStatus` would be accepted now.",

  "Artifact.state": "`changed`: not what was shared; `missing`: the file is gone.",
  "Upload.sessionId": "Null until the upload is sent with a message.",
  "Upload.expiresAt": "The file is deleted then.",

  "ProviderInfo.capabilities": "What this kind of agent can do; hide the rest.",
  "ProviderInfo.texts": "Texts for the provider's codes (`en`, sometimes `uk`).",
  "ProviderInfo.machine": "Present when the provider is another computer.",
  UsageSnapshot: "Usage limits, ready to show.",
  "UsageSnapshot.indicator.valuePct": "The share that is left.",
  "LaunchCandidate.markersMatch": "The folder looks made for this agent; rank it first.",
  "LaunchCandidate.options": "Fields for the launch form; send their values in `options`.",
  "LaunchCandidate.warningCode": "A launch may fail for this reason; warn, do not block.",
  "LaunchCandidate.trustRequired": "Ask the user to trust the folder and send `trustFolder`.",

  "UpdateStatus.reason": "A code saying why it waits or failed.",
  "RemoteAccess.managed": "The hub set the address itself, so it can take it away.",
  "Machine.link": "Whether the other computer is reachable.",
  "MachineList.pairings": "Pairings started here that wait for the other computer's user.",

  "sessions.sendMessage.text": "Exactly what the agent gets; may be empty with attachments.",
  "sessions.sendMessage.attachments": "Ids from `POST /api/v1/uploads`.",
  "sessions.launch.prompt": "The first message.",
  "sessions.launch.attachments": "Ids from `POST /api/v1/uploads`.",
  "sessions.launch.permissionMode": "Default: the user's own settings.",
  "sessions.launch.provider": "Needed when more than one agent can be launched.",
  "sessions.launch.options": "Values of `LaunchCandidate.options` by id.",
  "sessions.launch.model": "A `ProjectModel.value`.",
  "sessions.launch.trustFolder": "The user trusts the folder.",
  "sessions.continue.takeOver": "Move an idle session from the IDE into the hub.",
  "sessions.setPermissionMode.mode":
    "`bypassPermissions` is refused unless the hub launched the session in it.",
  "sessions.setModel.model": "Null: back to the project's default.",
  "sessions.setModel.effort": "Null: back to the model's default.",
  "sessions.markSeen.turnEndAt": "The session's `unseenTurnEndAt`.",
  "sessions.stop.interrupt": "Interrupt a running turn first (default true).",
  "machines.pair.origin": "The other hub's address. Give this or `link`.",
  "machines.pair.link": "A pairing link made on the other hub.",
  "projects.register.path": "Absolute, or starting with `~`.",
  "projects.update.ignoredFolders": "Replaces the list.",
  "updates.install.version": "`offer.version`, so that nothing newer slips in.",
  "updates.install.acceptSettings": "The user saw the list of settings changes.",
  "updates.configure.autoInstall": "True: install by itself once the hub is free.",
  "updates.rollback.acceptDataLoss": "The user accepts that newer data is lost.",

  "EventEnvelope.data": "Depends on `type`.",
  "AuthFrame.resume": "Where you are; missed events are replayed.",
  "ReadyFrame.replayed": "How many missed events follow.",
  "ConversationFrame.reset": "Load the conversation page again.",
};
