import type { FolderListing } from "@agent-hub/contract";
import { describe, expect, it } from "vitest";
import { ApiError, NetworkError } from "../api/client.ts";
import {
  BROWSER_START,
  browserReducer,
  canChoose,
  classifyFailure,
  statusWord,
} from "./folder-browser-state.ts";

const listing = (path: string, status: FolderListing["status"] = "ok"): FolderListing => ({
  path,
  status,
  crumbs: [],
  parent: null,
  folders: [],
  truncated: false,
});

describe("browserReducer", () => {
  it("keeps the old listing while the next loads, then replaces it", () => {
    let s = browserReducer(BROWSER_START, { type: "request", id: 1 });
    s = browserReducer(s, { type: "loaded", id: 1, listing: listing("/a") });
    s = browserReducer(s, { type: "request", id: 2 });
    expect(s.loading).toBe(true);
    expect(s.listing?.path).toBe("/a");
    s = browserReducer(s, { type: "loaded", id: 2, listing: listing("/b") });
    expect(s.listing?.path).toBe("/b");
    expect(s.loading).toBe(false);
  });

  it("drops a slow answer for an earlier folder, success or failure", () => {
    let s = browserReducer(BROWSER_START, { type: "request", id: 1 });
    s = browserReducer(s, { type: "request", id: 2 });
    s = browserReducer(s, { type: "loaded", id: 2, listing: listing("/new") });
    s = browserReducer(s, { type: "loaded", id: 1, listing: listing("/old") });
    s = browserReducer(s, { type: "failed", id: 1, failure: "network" });
    expect(s.listing?.path).toBe("/new");
    expect(s.failure).toBeNull();
  });

  it("keeps the last listing visible after a failure", () => {
    let s = browserReducer(BROWSER_START, { type: "request", id: 1 });
    s = browserReducer(s, { type: "loaded", id: 1, listing: listing("/a") });
    s = browserReducer(s, { type: "request", id: 2 });
    s = browserReducer(s, { type: "failed", id: 2, failure: "unreadable" });
    expect(s.failure).toBe("unreadable");
    expect(s.listing?.path).toBe("/a");
  });
});

describe("classifyFailure", () => {
  it("maps the core's codes; an unknown 404 is an old core", () => {
    expect(classifyFailure(new ApiError(403, "path_not_readable", "x"))).toBe("unreadable");
    expect(classifyFailure(new ApiError(404, "path_not_found", "x"))).toBe("missing");
    expect(classifyFailure(new ApiError(409, "path_not_directory", "x"))).toBe("missing");
    expect(classifyFailure(new ApiError(404, "not_found", "x"))).toBe("oldCore");
    expect(classifyFailure(new NetworkError("x"))).toBe("network");
    expect(classifyFailure(new Error("x"))).toBe("generic");
  });
});

describe("statusWord and canChoose", () => {
  it("is quiet for an ok folder and names a project", () => {
    expect(statusWord("ok")).toBeNull();
    expect(statusWord("project", "Alpha")).toBe("проєкт «Alpha»");
    expect(statusWord("contains_project")).toBe("містить проєкт");
  });

  it("allows choosing only an ok folder, never the drives list", () => {
    expect(canChoose(listing("/a"))).toBe(true);
    expect(canChoose(listing("/a", "home"))).toBe(false);
    expect(canChoose(listing(""))).toBe(false);
    expect(canChoose(null)).toBe(false);
  });
});
