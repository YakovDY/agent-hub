import { z } from "zod";
import { Time } from "./common.ts";

/**
 * E02 story 6 (Agents share artifacts for review, AD-45) additions to API v1: the artifact
 * index row a session shared through `share_artifact`, its list and its events. Metadata only
 * (AD-18): file bytes are read on demand by the content route and never stored or evented.
 */

/** `art_` + ULID. */
export const ArtifactId = z.string().regex(/^art_[0-9A-HJKMNP-TV-Z]{26}$/);
export type ArtifactId = z.infer<typeof ArtifactId>;

/**
 * Re-checked on list and open: `changed` when the bytes' sha256 differs from share time,
 * `missing` when the file is gone. Open enum.
 */
export const ArtifactState = z.enum(["ok", "changed", "missing"]);
export type ArtifactState = z.infer<typeof ArtifactState>;

/** Limits of the share fields (the ingress and the tool keep the same bounds). */
export const ARTIFACT_LIMITS = Object.freeze({ path: 4096, title: 200, note: 2000 });

export const Artifact = z.object({
  artifactId: ArtifactId,
  sessionId: z.string(),
  projectId: z.string(),
  /** realpath at share time. */
  path: z.string(),
  /** Relative to the project root. */
  relativePath: z.string(),
  title: z.string().max(ARTIFACT_LIMITS.title),
  note: z.string().max(ARTIFACT_LIMITS.note).nullable(),
  /** The bare media type from the extension table (e.g. `text/markdown`). */
  mime: z.string(),
  size: z.number().int().min(0),
  /** Hex, at share time. */
  sha256: z.string(),
  sharedAt: Time,
  toolUseId: z.string(),
  state: ArtifactState,
});
export type Artifact = z.infer<typeof Artifact>;

/** `GET /api/v1/sessions/{sessionId}/artifacts`: newest first. */
export const ArtifactList = z.object({
  items: z.array(Artifact),
});
export type ArtifactList = z.infer<typeof ArtifactList>;

/** `artifact.shared` and `artifact.updated` (state changed on re-check). */
export const ArtifactEventData = z.object({
  artifact: Artifact,
});
export type ArtifactEventData = z.infer<typeof ArtifactEventData>;
