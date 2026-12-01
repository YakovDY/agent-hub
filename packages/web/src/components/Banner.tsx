import type { Banner as BannerState } from "../state/roster.ts";

export function bannerText(banner: NonNullable<BannerState>): string {
  switch (banner.kind) {
    case "connecting":
      return "connecting";
    case "reconnecting":
      return `reconnecting (${banner.attempt})`;
    case "resyncing":
      return "resyncing";
    case "stale":
      return "stale";
  }
}

const HINT: Record<NonNullable<BannerState>["kind"], string> = {
  connecting: "Connecting to the core…",
  reconnecting: "The link to the core dropped; trying again.",
  resyncing: "Catching up with the core…",
  stale: "No word from the core for 60 s; what you see may be out of date.",
};

/** The connection banner: hidden while the roster is live and current. */
export function Banner({ banner }: { banner: BannerState }) {
  if (banner === null) return null;
  return (
    <div className="banner" role="status" data-banner={banner.kind}>
      <strong>{bannerText(banner)}</strong> <span className="muted">{HINT[banner.kind]}</span>
    </div>
  );
}
