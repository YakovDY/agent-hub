import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  PIXI_FUNCTION_SITE_COUNT,
  PIXI_FUNCTION_SITES,
  probesEval,
  scanDist,
  scanHtml,
  scanScript,
} from "./csp-scan.ts";

describe("csp:scan", () => {
  it("passes a shell with external scripts and styles", () => {
    const html =
      '<!doctype html><html><head><link rel="stylesheet" href="/a.css"><script type="module" crossorigin src="/assets/a.js"></script></head><body><div id="root" style="color:red"></div></body></html>';
    expect(scanHtml("index.html", html)).toEqual([]);
  });

  it("flags an inline script, with or without attributes", () => {
    expect(scanHtml("i.html", "<script>alert(1)</script>").map((f) => f.rule)).toEqual([
      "inline-script",
    ]);
    expect(scanHtml("i.html", '<script type="module">x()</script>').map((f) => f.rule)).toEqual([
      "inline-script",
    ]);
  });

  it("flags inline event handlers but not text that merely contains on…=", () => {
    expect(scanHtml("i.html", '<a href="/" onclick="x()">a</a>').map((f) => f.rule)).toEqual([
      "inline-handler",
    ]);
    expect(scanHtml("i.html", "<img src=x onerror=x()>").map((f) => f.rule)).toEqual([
      "inline-handler",
    ]);
    expect(scanHtml("i.html", '<p>button onclick="x" in prose</p><a href="/done=1">a</a>')).toEqual(
      [],
    );
  });

  it("flags eval( and new Function( in scripts but not names that end in eval", () => {
    expect(scanScript("a.js", "var x=eval('1')").map((f) => f.rule)).toEqual(["eval"]);
    expect(scanScript("a.js", "const f = new Function('a','return a')").map((f) => f.rule)).toEqual(
      ["new-function"],
    );
    expect(
      scanScript("a.js", "try{return Function(`return 1`)}catch{}").map((f) => f.rule),
    ).toEqual(["new-function"]);
    expect(scanScript("a.js", "retrieval(1); obj.eval(2); const evaluate = 3")).toEqual([]);
    expect(scanScript("a.js", "myFunction(1); o.Function(2)")).toEqual([]);
  });

  it("wants zod's setting in the chunk of its probe", () => {
    const probe = "try{return Function(``),!0}catch{return!1}";
    expect(probesEval(probe)).toBe(true);
    expect(probesEval(`${probe};E({jitless:!0})`)).toBe(false);
    expect(probesEval("const a=1")).toBe(false);
  });

  it("allows only zod's allowsEval probe (dead under jitless)", () => {
    expect(scanScript("a.js", "try{return Function(``),!0}catch{return!1}")).toEqual([]);
  });

  describe("PixiJS allowlist (AD-84)", () => {
    const SITES = [
      "Function(`param1`,`param2`,`param3`,`return param1[param2] === param3;`)",
      "Function(`uv`,`data`,`dataInt32`,`offset`,a)",
      "Function(`r`,`s`,`sD`,s)",
      "Function(`ud`,`uv`,`renderer`,`syncData`,n.join(`\n`))",
      "Function(`ps`,`f32v`,`u32v`,i)",
    ];
    const chunk = SITES.map((site, i) => `function f${i}(){return ${site}}`).join(";");

    it("allows exactly the pinned sites in a meadow-pixi chunk", () => {
      expect(SITES).toHaveLength(PIXI_FUNCTION_SITE_COUNT);
      expect(PIXI_FUNCTION_SITES).toHaveLength(PIXI_FUNCTION_SITE_COUNT);
      expect(scanScript("assets/meadow-pixi-abc.js", chunk)).toEqual([]);
    });

    it("flags an extra site, in any hit position", () => {
      const extra = `${chunk};var z=new Function('a','return a')`;
      expect(scanScript("assets/meadow-pixi-abc.js", extra).map((f) => f.rule)).toEqual([
        "new-function",
      ]);
    });

    it("flags the pinned text outside a meadow-pixi chunk", () => {
      expect(scanScript("assets/main-abc.js", chunk)).toHaveLength(SITES.length);
    });

    describe("in a dist", () => {
      let dir: string;
      beforeEach(() => {
        dir = mkdtempSync(join(tmpdir(), "csp-scan-pixi-"));
        mkdirSync(join(dir, "assets"));
      });
      afterEach(() => rmSync(dir, { recursive: true, force: true }));

      it("requires every pinned pattern exactly once, not just five sites", () => {
        writeFileSync(
          join(dir, "assets", "meadow-pixi-x.js"),
          [...SITES.slice(0, 4), SITES[0]].map((site) => `x(${site})`).join(";"),
        );
        expect(scanDist(dir).map((f) => f.rule)).toEqual(["pixi-allowlist"]);
        writeFileSync(join(dir, "assets", "meadow-pixi-x.js"), chunk);
        expect(scanDist(dir)).toEqual([]);
      });

      it("passes with the pinned count and fails on a changed count", () => {
        writeFileSync(join(dir, "assets", "meadow-pixi-x.js"), chunk);
        expect(scanDist(dir)).toEqual([]);
        writeFileSync(
          join(dir, "assets", "meadow-pixi-x.js"),
          SITES.slice(1)
            .map((site) => `x(${site})`)
            .join(";"),
        );
        expect(scanDist(dir).map((f) => f.rule)).toEqual(["pixi-allowlist"]);
      });

      it("fails on an extra site, a site elsewhere and eval anywhere", () => {
        writeFileSync(join(dir, "assets", "meadow-pixi-x.js"), `${chunk};Function('x')`);
        expect(scanDist(dir).map((f) => f.rule)).toEqual(["new-function"]);
        writeFileSync(join(dir, "assets", "meadow-pixi-x.js"), chunk);
        writeFileSync(join(dir, "assets", "other.js"), SITES[0] as string);
        expect(scanDist(dir).map((f) => `${f.file}:${f.rule}`)).toEqual([
          "assets/other.js:new-function",
        ]);
        rmSync(join(dir, "assets", "other.js"));
        writeFileSync(join(dir, "assets", "meadow-pixi-x.js"), `${chunk};eval('1')`);
        expect(scanDist(dir).map((f) => f.rule)).toEqual(["eval"]);
      });
    });
  });

  describe("eager PixiJS chunks (AD-83)", () => {
    let dir: string;
    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), "csp-scan-eager-"));
      mkdirSync(join(dir, "assets"));
      mkdirSync(join(dir, "m"));
      writeFileSync(join(dir, "assets", "meadow-pixi-x.js"), "export const p = 1;");
      writeFileSync(
        join(dir, "assets", "pixi-y.js"),
        'import{p}from"./meadow-pixi-x.js";export{p};',
      );
    });
    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    it("passes when the entry reaches PixiJS only through a dynamic import", () => {
      writeFileSync(
        join(dir, "index.html"),
        '<script type="module" src="/assets/main.js"></script>',
      );
      writeFileSync(
        join(dir, "assets", "main.js"),
        'import{a}from"./shared.js";const m=()=>import("./pixi-y.js");export{m,a};',
      );
      writeFileSync(join(dir, "assets", "shared.js"), "export const a = 1;");
      expect(scanDist(dir).filter((f) => f.rule === "meadow-eager")).toEqual([]);
    });

    it("flags a static import, a transitive one, a script tag and a modulepreload", () => {
      writeFileSync(
        join(dir, "index.html"),
        '<script type="module" src="/assets/main.js"></script>',
      );
      writeFileSync(join(dir, "assets", "main.js"), 'import"./shared.js";');
      writeFileSync(join(dir, "assets", "shared.js"), 'export{p}from"./pixi-y.js";');
      let eager = scanDist(dir).filter((f) => f.rule === "meadow-eager");
      expect(eager.map((f) => f.file)).toEqual(["index.html"]);
      expect(eager[0]?.excerpt).toContain("meadow-pixi-x.js");
      writeFileSync(join(dir, "assets", "shared.js"), "export const a = 1;");
      writeFileSync(
        join(dir, "m", "index.html"),
        '<script type="module" src="/assets/main.js"></script><script src="/assets/meadow-pixi-x.js"></script>',
      );
      eager = scanDist(dir).filter((f) => f.rule === "meadow-eager");
      expect(eager.map((f) => f.file)).toEqual(["m/index.html"]);
      writeFileSync(
        join(dir, "m", "index.html"),
        '<link rel="modulepreload" crossorigin href="/assets/meadow-pixi-x.js">',
      );
      expect(scanDist(dir).filter((f) => f.rule === "meadow-eager")).toHaveLength(1);
    });
  });

  describe("scanDist", () => {
    let dir: string;
    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), "csp-scan-"));
      mkdirSync(join(dir, "assets"));
    });
    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    it("walks html and js files and reports their relative names", () => {
      writeFileSync(join(dir, "index.html"), '<script src="/assets/a.js"></script>');
      writeFileSync(join(dir, "assets", "a.js"), "export const a = 1;");
      expect(scanDist(dir)).toEqual([]);
      writeFileSync(join(dir, "assets", "b.js"), "eval('x')");
      writeFileSync(join(dir, "m.html"), "<script>x()</script>");
      expect(
        scanDist(dir)
          .map((f) => `${f.file}:${f.rule}`)
          .sort(),
      ).toEqual(["assets/b.js:eval", "m.html:inline-script"]);
    });
  });
});
