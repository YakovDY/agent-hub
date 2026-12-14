import { ConversationItem } from "@agent-hub/contract";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ConversationItemView } from "../pages/ConversationPage.tsx";
import { AttachmentChipsView, isExpired, sizeText } from "./AttachmentChips.tsx";

const SESSION = "11111111-2222-4333-8444-555555555555";
const AT = Date.parse("2026-12-14T10:00:00.000Z");
const attachment = (n: string, extra = {}) => ({
  uploadId: `upl_01JABCDEFGHJKMNPQRSTVWXYZ${n}`,
  name: `file-${n}.png`,
  kind: "image" as const,
  bytes: 421_000,
  expiresAt: "2026-12-14T22:00:00.000Z",
  expired: false,
  preview: true,
  ...extra,
});

describe("attachment chips", () => {
  it("shows a chip and the thumbnail of a not-expired image", () => {
    const html = renderToStaticMarkup(
      <AttachmentChipsView
        attachments={[attachment("0")]}
        now={AT}
        thumbs={new Map([[attachment("0").uploadId, "blob:http://hub/1"]])}
      />,
    );
    expect(html).toContain("file-0.png");
    expect(html).toContain("421 КБ");
    expect(html).toContain('src="blob:http://hub/1"');
    expect(html).not.toContain("термін минув");
  });

  it("flips to expired at expiresAt: chip text, no thumbnail", () => {
    const a = attachment("0");
    const thumbs = new Map([[a.uploadId, "blob:http://hub/1"]]);
    const before = Date.parse(a.expiresAt) - 1;
    const at = Date.parse(a.expiresAt);
    expect(isExpired(a, before)).toBe(false);
    expect(isExpired(a, at)).toBe(true);
    const html = renderToStaticMarkup(
      <AttachmentChipsView attachments={[a]} now={at} thumbs={thumbs} />,
    );
    expect(html).toContain("термін минув");
    expect(html).toContain("attachment-expired");
    expect(html).not.toContain("<img");
  });

  it("honours the core's expired flag and gives non-images a chip only", () => {
    const html = renderToStaticMarkup(
      <AttachmentChipsView
        attachments={[
          attachment("0", { expired: true }),
          attachment("1", { kind: "video", preview: false, bytes: 38 * 1_000_000 }),
        ]}
        now={AT}
        thumbs={new Map()}
      />,
    );
    expect(html.match(/термін минув/g)).toHaveLength(1);
    expect(html).toContain("38,0 МБ");
    expect(sizeText(10)).toBe("1 КБ");
  });

  it("renders under a hub message without raw text; wire schema accepts the item", () => {
    const item = ConversationItem.parse({
      itemId: "u1:0",
      kind: "user_text",
      at: "2026-12-14T10:00:00.000Z",
      agentId: null,
      parentToolUseId: null,
      cut: false,
      origin: "hub",
      text: "look",
      attachments: [attachment("0")],
    });
    const html = renderToStaticMarkup(<ConversationItemView item={item} sessionId={SESSION} />);
    expect(html).toContain("look");
    expect(html).toContain("file-0.png");
    expect(html).not.toContain("hub-attachments");
    const none = renderToStaticMarkup(
      <ConversationItemView
        item={{ ...item, attachments: undefined, text: "" }}
        sessionId={SESSION}
      />,
    );
    expect(none).not.toContain("attachments");
  });
});
