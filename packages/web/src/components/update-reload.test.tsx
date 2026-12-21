import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { t } from "../i18n/uk.ts";
import { ToastStack } from "./ToastStack.tsx";
import { pageIsStale, reloadToast } from "./update-reload.tsx";

describe("the reload toast rule", () => {
  it("shows only when the core's version differs from the page's first one", () => {
    expect(pageIsStale("0.8.0", "0.9.0")).toBe(true);
    expect(pageIsStale("0.8.0", "0.8.0")).toBe(false);
  });

  it("does not show before a snapshot or when only the connection was lost", () => {
    expect(pageIsStale(null, "0.9.0")).toBe(false);
    expect(pageIsStale("0.8.0", null)).toBe(false);
    expect(pageIsStale("0.8.0", undefined)).toBe(false);
  });

  it("is a sticky toast with the button and no reload of its own", () => {
    const toast = reloadToast(() => {});
    expect(toast.sticky).toBe(true);
    const html = renderToStaticMarkup(<ToastStack toasts={[toast]} />);
    expect(html).toContain(t("updates.reload.title"));
    expect(html).toContain(t("updates.reload.button"));
    expect(html).toContain('aria-label="Закрити"');
  });
});
