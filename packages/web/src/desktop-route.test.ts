import { describe, expect, it } from "vitest";
import { desktopRoute } from "./desktop-route.ts";

describe("desktopRoute (R1, AD-96)", () => {
  it("shows the meadow beside the sidebar on every route but the viewer and /pair", () => {
    const cases: Array<[string, string, string]> = [
      ["/", "", "home"],
      ["/sessions/abc", "", "conversation"],
      ["/sessions/abc/subagents/x1", "", "conversation"],
      ["/settings", "", "settings"],
      ["/metrics", "", "metrics"],
      ["/attention", "", "attention"],
      ["/attention/r1", "", "attention"],
      ["/projects/p1/launch", "", "launch"],
      ["/projects/p1/history", "", "history"],
    ];
    for (const [path, search, sidebar] of cases) {
      expect(desktopRoute(path, search), path).toEqual({ layout: "hub", sidebar });
    }
  });

  it("keeps the artifact viewer and /pair full-page", () => {
    expect(desktopRoute("/pair", "")).toEqual({ layout: "full" });
    expect(desktopRoute("/artifacts/a1", "")).toEqual({ layout: "full" });
    expect(desktopRoute("/sessions/s1/file", "?path=%2Fa.md")).toEqual({ layout: "full" });
  });
});
