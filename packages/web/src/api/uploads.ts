import { fetchContent } from "./artifacts.ts";

/** `GET /api/v1/uploads/{uploadId}/content`: an image upload, served for chat thumbnails only. */
export function uploadContentUrl(uploadId: string): string {
  return `/api/v1/uploads/${encodeURIComponent(uploadId)}/content`;
}

/** The image's bytes as a `Blob` (Bearer header; the token never travels in a URL). */
export async function fetchUploadImage(token: string, uploadId: string): Promise<Blob> {
  return (await fetchContent(token, uploadContentUrl(uploadId))).blob;
}
