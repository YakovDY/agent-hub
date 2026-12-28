import { z } from "zod";

/**
 * Error codes the core sends (E01, plus E02's and E03's as they are built). The list is closed per endpoint but open on the
 * wire: clients treat an unknown code as a generic error.
 */
export const ErrorCodes = {
  badRequest: "bad_request",
  notFound: "not_found",
  hostNotAllowed: "host_not_allowed",
  rateLimited: "rate_limited",
  internal: "internal",
  unauthenticated: "unauthenticated",
  tokenExpired: "token_expired",
  deviceUnknown: "device_unknown",
  nonceInvalid: "nonce_invalid",
  signatureInvalid: "signature_invalid",
  keyInvalid: "key_invalid",
  pairingCodeInvalid: "pairing_code_invalid",
  pairingCodeExpired: "pairing_code_expired",
  pairingLocked: "pairing_locked",
  projectNotFound: "project_not_found",
  sessionNotFound: "session_not_found",
  deviceNotFound: "device_not_found",
  pathNotFound: "path_not_found",
  pathNotDirectory: "path_not_directory",
  pathForbidden: "path_forbidden",
  pathAlreadyRegistered: "path_already_registered",
  pathOverlaps: "path_overlaps",
  // FB-97: the folder exists but could not be listed (permissions, no answer in time; 403).
  pathNotReadable: "path_not_readable",
  colorInvalid: "color_invalid",
  // FB-50 additions.
  ignoredFoldersInvalid: "ignored_folders_invalid",
  sleepSweepInvalid: "sleep_sweep_invalid",
  sessionActive: "session_active",
  // FB-57 addition.
  titleInvalid: "title_invalid",
  commandIdReused: "command_id_reused",
  historyUnavailable: "history_unavailable",
  // E02 additions (steer.ts).
  transcriptUnavailable: "transcript_unavailable",
  subagentNotFound: "subagent_not_found",
  // FB-113: the session is not live and certainly has no transcript; retrying is no use (404).
  transcriptMissing: "transcript_missing",
  sessionNotLive: "session_not_live",
  sessionNotWorking: "session_not_working",
  channelBusy: "channel_busy",
  channelFailed: "channel_failed",
  unsupported: "unsupported",
  launchFailed: "launch_failed",
  hostLimitReached: "host_limit_reached",
  // FB-95: the first launch in a folder the user has not trusted yet (409).
  folderTrustRequired: "folder_trust_required",
  // FB-64: updates of the hub (409).
  updateChanged: "update_changed",
  updateSettingsConsent: "update_settings_consent",
  updateDataLoss: "update_data_loss",
  updateBusy: "update_busy",
  notHubHeld: "not_hub_held",
  sessionLive: "session_live",
  // E03 additions (attention.ts).
  attentionNotFound: "attention_not_found",
  alreadyResolved: "already_resolved",
  notAnswerable: "not_answerable",
  invalidAnswers: "invalid_answers",
  // E02 story 6 additions (artifacts.ts).
  artifactNotFound: "artifact_not_found",
  artifactMissing: "artifact_missing",
  artifactTooLarge: "artifact_too_large",
  fileNotFound: "file_not_found",
  pathOutsideProject: "path_outside_project",
  // E06 additions (remote.ts).
  remoteOriginUnset: "remote_origin_unset",
  pushEndpointInvalid: "push_endpoint_invalid",
  pushNotSubscribed: "push_not_subscribed",
  pushDisabled: "push_disabled",
  // E04 story 3 additions (watchdog.ts).
  askNotPossible: "ask_not_possible",
  // E04 story 4 additions (watchdog.ts).
  episodeNotFlagged: "episode_not_flagged",
  // FB-62 additions (uploads.ts).
  uploadTooLarge: "upload_too_large",
  uploadQuota: "upload_quota",
  uploadType: "upload_type",
  uploadNotFound: "upload_not_found",
  uploadExpired: "upload_expired",
  uploadBoundElsewhere: "upload_bound_elsewhere",
  uploadSent: "upload_sent",
  lengthRequired: "length_required",
  // FB-83/FB-99 additions (pair-requests.ts, remote.ts).
  /** The device's role does not allow the request (403). */
  roleForbidden: "role_forbidden",
  /** Allowed only from the computer itself (403). */
  localOnly: "local_only",
  /** No person's device was ever paired here, so nobody could confirm (409). */
  pairingUnavailable: "pairing_unavailable",
  /** Too many pair requests are open (429). */
  pairRequestsFull: "pair_requests_full",
  /** Unknown, expired or answered (404). */
  pairRequestNotFound: "pair_request_not_found",
  /** The nonce does not fit the request (403). */
  pairRequestMismatch: "pair_request_mismatch",
  /** The request was already revealed (409). */
  pairRequestRevealed: "pair_request_revealed",
  keyAlreadyPaired: "key_already_paired",
  remoteUnavailable: "remote_unavailable",
  // FB-83 machines (machines.ts).
  machineNotFound: "machine_not_found",
  /** The other hub did not answer (502). */
  machineUnreachable: "machine_unreachable",
  /** The other hub lacks a required feature (409). */
  machineOutdated: "machine_outdated",
  /** The other hub needs a newer version of this one (409). */
  hubOutdated: "hub_outdated",
  /** The address is this hub itself (409). */
  machineIsSelf: "machine_is_self",
  /** This hub is already connected (409). */
  machineKnown: "machine_known",
  /** Not `https:` (or `http:` on a loopback name), or more than an origin (400). */
  machineAddressInvalid: "machine_address_invalid",
  /** Not a pairing link with a code (400). */
  machineLinkInvalid: "machine_link_invalid",
  /** The other hub refused to pair; `details.code` is its own reason (409). */
  machinePairingRefused: "machine_pairing_refused",
  machinePairingNotFound: "machine_pairing_not_found",
  /** FB-83 R6: the link broke or went silent while a file was on its way (502). */
  transferInterrupted: "transfer_interrupted",
  // FB-83 R5 and FB-104: control of another computer.
  /** The command may or may not have run; it is never run again under this id (502). */
  unknownOutcome: "unknown_outcome",
  /** The id was closed by an outcome query that answered `never` (409). */
  commandClosed: "command_closed",
  /** The device lacks a right its user has to grant (403). */
  rightMissing: "right_missing",
  // FB-116: the gateway's own refusals; anything else under `/api/v1/via/` is the target's.
  /** No computer with this core id is linked here (404). */
  gatewayComputerUnknown: "gateway_computer_unknown",
  /** The path leaves `/api/`, or the road has this core, a core twice or too many steps (400). */
  gatewayRoadRefused: "gateway_road_refused",
  /** The computer behind the gateway does not answer (502). */
  gatewayUnreachable: "gateway_unreachable",
  /** It did not connect or answer in time (504). */
  gatewayTimeout: "gateway_timeout",
  /** It answered with a redirect, which is never followed (502). */
  gatewayRedirect: "gateway_redirect",
  /** This caller has too many requests or sockets open through the gateway (429). */
  gatewayBusy: "gateway_busy",
  /** The body is larger than the gateway carries (413). */
  gatewayTooLarge: "gateway_too_large",
} as const;
export type ErrorCode = (typeof ErrorCodes)[keyof typeof ErrorCodes];

export const ErrorBody = z.object({
  code: z.string(),
  message: z.string(),
  details: z.record(z.string(), z.unknown()).optional(),
});
export type ErrorBody = z.infer<typeof ErrorBody>;

/** Every non-command error: `{error: {code, message, details?}}`. */
export const ErrorEnvelope = z.object({
  error: ErrorBody,
});
export type ErrorEnvelope = z.infer<typeof ErrorEnvelope>;
