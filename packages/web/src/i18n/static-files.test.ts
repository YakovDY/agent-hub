/**
 * `sw-push.js`, the two manifests and the two `index.html` files are not bundled, so they cannot
 * import the message module; they hold literal copies. This keeps the copies equal to it.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { t } from "./uk.ts";

const ROOT = resolve(import.meta.dirname, "../..");
const read = (path: string): string => readFileSync(resolve(ROOT, path), "utf8");
const manifest = (path: string): Record<string, unknown> => JSON.parse(read(path));

describe("static files mirror the message module", () => {
  it("sw-push.js shows the Ukrainian titles", () => {
    const source = read("public/sw-push.js");
    expect(source).toContain(`const ATTENTION_TITLE = ${JSON.stringify(t("sw.attentionTitle"))};`);
    expect(source).toContain(`const TEST_TITLE = ${JSON.stringify(t("sw.testTitle"))};`);
    expect(source).toContain(`const ACCOUNT_TITLE = ${JSON.stringify(t("sw.accountTitle"))};`);
  });

  it("the desktop manifest names the app", () => {
    const desktop = manifest("public/manifest.webmanifest");
    expect(desktop.name).toBe(t("manifest.name"));
    expect(desktop.short_name).toBe(t("manifest.shortName"));
    expect(desktop.description).toBe(t("manifest.description"));
    expect(desktop.lang).toBe("uk");
  });

  it("the phone manifest names the app", () => {
    const phone = manifest("public/m/manifest.webmanifest");
    expect(phone.name).toBe(t("manifest.nameMobile"));
    expect(phone.short_name).toBe(t("manifest.shortNameMobile"));
    expect(phone.description).toBe(t("manifest.descriptionMobile"));
    expect(phone.lang).toBe("uk");
  });

  it("both entry pages are Ukrainian and carry the app title", () => {
    const desktop = read("index.html");
    const phone = read("m/index.html");
    expect(desktop).toContain('<html lang="uk" class="theme-clear">');
    expect(phone).toContain('<html lang="uk" class="theme-clear">');
    expect(desktop).toContain(`<title>${t("app.title")}</title>`);
    expect(phone).toContain(`<title>${t("app.titleMobile")}</title>`);
  });
});
