import { type PlainKey, t } from "../i18n/uk.ts";
import type { Banner as BannerState } from "../state/roster.ts";

export function bannerText(banner: NonNullable<BannerState>): string {
  switch (banner.kind) {
    case "connecting":
      return t("banner.connecting");
    case "reconnecting":
      return t("banner.reconnecting", { attempt: banner.attempt });
    case "resyncing":
      return t("banner.resyncing");
    case "stale":
      return t("banner.stale");
  }
}

const HINT = {
  connecting: "banner.connecting.hint",
  reconnecting: "banner.reconnecting.hint",
  resyncing: "banner.resyncing.hint",
  stale: "banner.stale.hint",
} as const satisfies Record<NonNullable<BannerState>["kind"], PlainKey>;

/** The connection banner: hidden while the roster is live and current. */
export function Banner({ banner }: { banner: BannerState }) {
  if (banner === null) return null;
  return (
    <div className="banner" role="status" data-banner={banner.kind}>
      <strong>{bannerText(banner)}</strong> <span className="muted">{t(HINT[banner.kind])}</span>
    </div>
  );
}
