/** FB-110: one shield per mode, so a narrow composer still tells them apart. */
const MARKS: Record<string, string> = {
  default: "M9.8 9.7a2.3 2.3 0 1 1 3.3 2.1c-.7.4-1.1.8-1.1 1.6M12 16.4h.01",
  acceptEdits: "M8.6 15.4l.5-2.3 4.9-4.9 1.8 1.8-4.9 4.9z",
  plan: "M8.8 9h6.4M8.8 12.3h6.4M8.8 15.6h3.6",
  auto: "M13 7.5l-3.6 5h2.9l-1.3 4 3.6-5h-2.9z",
  dontAsk: "M8.5 12h7",
  bypassPermissions: "M12 8v5M12 16.2h.01",
};

export function PermissionModeGlyph({ mode }: { mode: string | null }) {
  const mark = mode === null ? undefined : MARKS[mode];
  return (
    <svg
      className="mode-glyph"
      data-mode={mode ?? "unknown"}
      viewBox="0 0 24 24"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path
        d="M12 2.8l8 3v6c0 4.6-3.3 8-8 9.4-4.7-1.4-8-4.8-8-9.4v-6z"
        {...(mode === null ? { strokeDasharray: "3 2.6" } : {})}
      />
      {mark !== undefined && <path d={mark} />}
    </svg>
  );
}
