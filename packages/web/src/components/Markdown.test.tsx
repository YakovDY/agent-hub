/**
 * The one Markdown renderer (E02 story 1, criterion 10; AD-48): raw HTML stays text, no
 * script, no image fetch, `javascript:` links inert, `https` links open on click only with
 * `noopener noreferrer`.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Markdown, safeUrl } from "./Markdown.tsx";

function render(text: string): string {
  return renderToStaticMarkup(<Markdown text={text} />);
}

describe("Markdown renderer", () => {
  it("shows raw HTML and script tags as text, never as markup", () => {
    const html = render(
      [
        '<div onclick="alert(1)">raw <b>bold</b></div>',
        "",
        "<script>alert('x')</script>",
        "",
        'inline <img src="https://tracker.example/p.gif"> and <iframe src="https://e.example"></iframe>',
      ].join("\n"),
    );
    expect(html).not.toMatch(/<script|<div onclick|<b>|<img|<iframe/i);
    expect(html).toContain("&lt;script&gt;alert(&#x27;x&#x27;)&lt;/script&gt;");
    expect(html).toContain("&lt;div onclick=&quot;alert(1)&quot;&gt;");
  });

  it("never fetches Markdown images", () => {
    const html = render(
      "![logo](https://tracker.example/pixel.png) and ![](data:image/png;base64,AAAA)",
    );
    expect(html).not.toContain("<img");
    expect(html).toContain("[image: logo]");
    expect(html).toContain("[image]");
  });

  it("keeps javascript:, data: and relative links inert", () => {
    const html = render(
      "[a](javascript:alert(1)) [b](JAVASCRIPT:alert(2)) [c](data:text/html,x) [d](/api/v1/snapshot) [e](vbscript:x)",
    );
    expect(html).not.toMatch(/href=/);
    expect(html).not.toMatch(/javascript:|vbscript:|data:text/i);
    expect(html.match(/class="md-link-inert"/g)).toHaveLength(5);
  });

  it("opens https and mailto links only on click, in a new tab, without opener or referrer", () => {
    const html = render(
      "See [docs](https://example.com/a?b=1) or mail [me](mailto:me@example.com).",
    );
    expect(html).toContain(
      '<a href="https://example.com/a?b=1" target="_blank" rel="noopener noreferrer">docs</a>',
    );
    expect(html).toContain(
      '<a href="mailto:me@example.com" target="_blank" rel="noopener noreferrer">me</a>',
    );
    // Nothing loads or navigates by itself.
    expect(html).not.toMatch(/<link|<meta|prefetch|preload|autofocus/i);
  });

  it("renders ordinary Markdown", () => {
    const html = render("**bold** and `code`\n\n- one\n- two");
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain("<code>code</code>");
    expect(html).toContain("<li>one</li>");
  });

  it("allows only http, https and mailto URLs", () => {
    const node = { type: "element", tagName: "a", properties: {}, children: [] } as never;
    expect(safeUrl("https://x.example", "href", node)).toBe("https://x.example");
    expect(safeUrl("http://x.example", "href", node)).toBe("http://x.example");
    expect(safeUrl(" mailto:a@b.c", "href", node)).toBe("mailto:a@b.c");
    expect(safeUrl("javascript:alert(1)", "href", node)).toBeNull();
    expect(safeUrl("//evil.example", "href", node)).toBeNull();
    expect(safeUrl("#top", "href", node)).toBeNull();
  });
});
