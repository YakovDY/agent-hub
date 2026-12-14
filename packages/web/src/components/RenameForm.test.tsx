/** FB-57: the inline rename field and the header's "Перейменувати" action (markup and texts). */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ApiError, NetworkError } from "../api/client.ts";
import { t } from "../i18n/uk.ts";
import { RENAME_MAX, RenameableHeading, RenameForm, renameFailureText } from "./RenameForm.tsx";

const noop = async () => {};

describe("RenameForm", () => {
  it("is a field prefilled with the current title, limited to 120 characters", () => {
    const html = renderToStaticMarkup(
      <RenameForm initial="Old name" hasHubTitle={false} onSave={noop} onClose={() => {}} />,
    );
    expect(html).toContain('value="Old name"');
    expect(html).toContain(`maxLength="${RENAME_MAX}"`);
    expect(html).toContain(`aria-label="${t("rename.inputLabel")}"`);
    expect(html).toContain(t("rename.save"));
    expect(html).toContain(t("rename.cancel"));
  });

  it("offers Claude's title back only while a hub title is set", () => {
    const without = renderToStaticMarkup(
      <RenameForm initial="" hasHubTitle={false} onSave={noop} onClose={() => {}} />,
    );
    expect(without).not.toContain(t("rename.restore"));
    const withHub = renderToStaticMarkup(
      <RenameForm initial="Mine" hasHubTitle onSave={noop} onClose={() => {}} />,
    );
    expect(withHub).toContain(t("rename.restore"));
  });
});

describe("RenameableHeading", () => {
  it("shows a focusable heading with a double-click hint and no rename button (FB-69)", () => {
    const html = renderToStaticMarkup(
      <RenameableHeading
        session={{ sessionId: "s1", title: "Mine", hubTitle: "Mine" }}
        heading="Mine"
      />,
    );
    expect(html).toContain("<h2");
    expect(html).toContain(">Mine</h2>");
    expect(html).toContain('tabindex="0"');
    expect(html).toContain(t("rename.dblHint"));
    expect(html).not.toContain("<button");
  });
});

describe("renameFailureText", () => {
  it("names the core's refusal and always shows its code", () => {
    expect(renameFailureText(new ApiError(400, "title_invalid", "x"))).toContain("title_invalid");
    expect(renameFailureText(new ApiError(400, "title_invalid", "x"))).toContain("120");
    expect(renameFailureText(new NetworkError("down"))).toBe(t("errors.networkDown"));
  });
});
