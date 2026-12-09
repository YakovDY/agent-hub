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
    expect(html).toContain("[зображення: logo]");
    expect(html).toContain("[зображення]");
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

  describe("GFM, highlighting and comments (FB-4, FB-6)", () => {
    it("renders tables", () => {
      const html = render("| a | b |\n|---|---|\n| 1 | 2 |");
      expect(html).toContain("<table>");
      expect(html).toContain("<th>a</th>");
      expect(html).toContain("<td>1</td>");
    });

    it("renders strikethrough", () => {
      expect(render("~~gone~~")).toContain("<del>gone</del>");
    });

    it("renders task lists as disabled checkboxes", () => {
      const html = render("- [x] done\n- [ ] todo");
      expect(html.match(/<input[^>]*type="checkbox"[^>]*disabled/g)).toHaveLength(2);
      expect(html.match(/checked/g)).toHaveLength(1);
    });

    it("turns autolinks into click-only links", () => {
      const html = render("see https://example.com/x and www.example.com");
      expect(html).toContain('href="https://example.com/x"');
      expect(html).toContain('target="_blank" rel="noopener noreferrer"');
      expect(html).toContain("www.example.com");
      expect(html.match(/<a /g)?.length).toBe(2);
    });

    it("highlights fenced code of a registered language", () => {
      const html = render("```ts\nconst x = 1\n```");
      expect(html).toMatch(/<code class="hljs language-ts">/);
      expect(html).toContain('<span class="hljs-keyword">const</span>');
    });

    it("leaves unknown and missing languages plain", () => {
      for (const fence of ["```foo\nconst x = 1\n```", "```\nconst x = 1\n```"]) {
        const html = render(fence);
        expect(html).toContain("const x = 1");
        expect(html).not.toContain("hljs-");
      }
    });

    it("drops block, inline and mixed comments", () => {
      const block = render("<!-- bmad:context -->\n\n# Title");
      expect(block).not.toContain("bmad:context");
      expect(block).not.toContain("&lt;!--");
      expect(block).toContain("<h1>Title</h1>");
      const inline = render("a <!-- hidden-i --> b");
      expect(inline).not.toContain("hidden-i");
      expect(inline).not.toContain("&lt;!--");
      expect(inline).toContain("<p>a  b</p>");
      const mixed = render("<!-- hidden-c -->\n<div>x</div>");
      expect(mixed).not.toContain("hidden-c");
      expect(mixed).not.toContain("&lt;!--");
      expect(mixed).toContain("&lt;div&gt;x&lt;/div&gt;");
    });

    it("drops CommonMark short comments", () => {
      for (const c of ["<!-->", "<!--->"]) {
        const html = render(`a ${c} b`);
        expect(html).not.toContain("&lt;!--");
        expect(html).toContain("<p>a  b</p>");
      }
    });

    it("keeps comments inside code verbatim", () => {
      const html = render("`<!-- k -->`\n\n```\n<!-- k -->\n```");
      expect(html.match(/&lt;!-- k --&gt;/g)).toHaveLength(2);
    });

    it("keeps raw HTML as text next to GFM", () => {
      const html = render("<script>alert(1)</script>\n\n<b>x</b>");
      expect(html).not.toMatch(/<script|<b>/);
      expect(html).toContain("&lt;b&gt;x&lt;/b&gt;");
    });

    it("keeps unsafe autolinks and footnote refs inert", () => {
      const html = render("<javascript:alert(1)> and note[^1]\n\n[^1]: text");
      expect(html).not.toMatch(/href="javascript:/);
      expect(html.match(/md-link-inert/g)?.length).toBeGreaterThanOrEqual(3);
      expect(html).not.toContain('href="#');
      expect(html).toMatch(/<h2 class="sr-only"[^>]*>Footnotes<\/h2>/);
    });
  });

  describe("line breaks (FB-21)", () => {
    const breaks = (text: string) => renderToStaticMarkup(<Markdown text={text} breaks />);

    it("renders a single newline as <br> only with breaks", () => {
      expect(breaks("one\ntwo")).toContain("one<br/>\ntwo");
      expect(render("one\ntwo")).not.toContain("<br");
    });

    it("keeps fenced code newlines and lists intact", () => {
      const html = breaks("```\na\nb\n```\n\n- x\n- y");
      expect(html).toContain("<code>a\nb\n</code>");
      expect(html).not.toContain("<br");
      expect(html).toContain("<li>x</li>");
    });
  });
});
