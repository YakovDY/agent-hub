/** FB-101: the header's project and heading for a session the roster lacks. */
import type { Project, Session } from "@agent-hub/contract";
import { describe, expect, it } from "vitest";
import { headerSource } from "./header-source.ts";

const shop = { projectId: "prj_1", name: "Shop", color: "#ff8800" } as Project;
const other = { projectId: "prj_2", name: "Other", color: "#0090ff" } as Project;
const ID = "f9ed277d-bd95-418f-92e1-413c9648eb54";
const roster = { sessionId: ID, projectId: "prj_2", title: "Live name" } as Session;

describe("headerSource", () => {
  it("takes the project and the history's title from the page when the roster lacks the session", () => {
    const source = headerSource(ID, undefined, { projectId: "prj_1", title: "Named" }, [
      shop,
      other,
    ]);
    expect(source.project).toBe(shop);
    expect(source.title).toBe("Named");
  });

  it("falls back to project and id when the history has no title", () => {
    const source = headerSource(ID, undefined, { projectId: "prj_1", title: null }, [shop]);
    expect(source.title).toBe("Shop \u00b7 f9ed277d");
  });

  it("the roster wins over the page", () => {
    const source = headerSource(ID, roster, { projectId: "prj_1", title: "Named" }, [shop, other]);
    expect(source.project).toBe(other);
    expect(source.projectId).toBe("prj_2");
    expect(source.title).toBe("Live name");
  });

  it("keeps the old fallback while the page is not loaded or the project is unknown", () => {
    expect(headerSource(ID, undefined, null, [shop])).toMatchObject({
      project: undefined,
      title: "f9ed277d",
    });
    const unknown = headerSource(ID, undefined, { projectId: "prj_x", title: "Named" }, [shop]);
    expect(unknown.project).toBeUndefined();
    expect(unknown.title).toBe("Named");
  });
});
