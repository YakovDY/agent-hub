import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Markdown } from "./Markdown.tsx";
import { splitMatches } from "./search-mark.ts";

describe("splitMatches (FB-42)", () => {
  it("splits around every case-insensitive match and joins back to the text", () => {
    const parts = splitMatches("Foo bar FOO baz foo", "foo");
    expect(parts.filter((p) => p.match).map((p) => p.text)).toEqual(["Foo", "FOO", "foo"]);
    expect(parts.map((p) => p.text).join("")).toBe("Foo bar FOO baz foo");
  });

  it("returns the text whole when nothing matches or the query is blank", () => {
    expect(splitMatches("nothing here", "zzz")).toEqual([{ text: "nothing here", match: false }]);
    expect(splitMatches("abc", "  ")).toEqual([{ text: "abc", match: false }]);
    expect(splitMatches("", "a")).toEqual([]);
  });

  it("treats regex characters in the query as plain text", () => {
    expect(splitMatches("a.b a+b", "a.b").filter((p) => p.match)).toHaveLength(1);
    expect(splitMatches("(x)", "(x)")[0]).toEqual({ text: "(x)", match: true });
  });
});

describe("Markdown highlight (FB-42)", () => {
  const render = (text: string, strong = false) =>
    renderToStaticMarkup(<Markdown text={text} highlight={{ query: "cat", strong }} />);

  it("marks matches in text, emphasis, inline code and fenced code, keeping the markup", () => {
    const html = render("A Cat and **big CAT**, `cat()`\n\n```ts\nconst cat = 1;\n```");
    expect(html.match(/<mark class="search-mark">/g)?.length).toBe(4);
    expect(html).toContain("<strong>big <mark");
    expect(html).toContain("<code>");
    expect(html).toContain("<pre>");
  });

  it("marks the current match more strongly", () => {
    expect(render("cat", true)).toContain('class="search-mark search-mark-current"');
    expect(render("cat", false)).not.toContain("search-mark-current");
  });

  it("changes nothing without a highlight or a match, and never lets raw HTML through", () => {
    expect(renderToStaticMarkup(<Markdown text="a cat" />)).not.toContain("<mark");
    expect(render("dog")).not.toContain("<mark");
    const html = render("<b>cat</b>");
    expect(html).not.toContain("<b>");
    expect(html).toContain("&lt;b&gt;");
  });
});
