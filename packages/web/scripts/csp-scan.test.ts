import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { scanDist, scanHtml, scanScript } from "./csp-scan.ts";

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

  it("allows only zod's allowsEval probe (dead under jitless)", () => {
    expect(scanScript("a.js", "try{return Function(``),!0}catch{return!1}")).toEqual([]);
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
