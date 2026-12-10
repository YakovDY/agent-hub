import type { ElementContent, Root as HastRoot } from "hast";
import { createContext } from "react";

/**
 * Conversation search highlight (FB-42). `query` is the text being searched (null = none) and
 * `current` the item id of the match the user last jumped to; its marks are the strong ones.
 */
export interface SearchMark {
  query: string | null;
  current: string | null;
}

export const NO_MARK: SearchMark = { query: null, current: null };

export const SearchMarkContext = createContext<SearchMark>(NO_MARK);

export interface TextPart {
  text: string;
  match: boolean;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Splits `text` around every case-insensitive occurrence of `query`; the parts join back to
 * `text`. An empty query or no match gives the text as one plain part (or none for "").
 */
export function splitMatches(text: string, query: string): TextPart[] {
  const needle = query.trim();
  if (text === "") return [];
  if (needle === "") return [{ text, match: false }];
  const pattern = new RegExp(escapeRegExp(needle), "giu");
  const parts: TextPart[] = [];
  let last = 0;
  for (const found of text.matchAll(pattern)) {
    const at = found.index ?? 0;
    if (found[0] === "") continue;
    if (at > last) parts.push({ text: text.slice(last, at), match: false });
    parts.push({ text: found[0], match: true });
    last = at + found[0].length;
  }
  if (last < text.length) parts.push({ text: text.slice(last), match: false });
  return parts.length === 0 ? [{ text, match: false }] : parts;
}

function mark(children: ElementContent[], query: string, className: string[]): ElementContent[] {
  const out: ElementContent[] = [];
  for (const child of children) {
    if (child.type === "text") {
      for (const part of splitMatches(child.value, query)) {
        out.push(
          part.match
            ? {
                type: "element",
                tagName: "mark",
                properties: { className },
                children: [{ type: "text", value: part.text }],
              }
            : { type: "text", value: part.text },
        );
      }
    } else if (child.type === "element") {
      child.children = mark(child.children, query, className);
      out.push(child);
    } else {
      out.push(child);
    }
  }
  return out;
}

/**
 * rehype plugin: wraps each match inside a text node of the rendered tree (code spans and
 * highlighted code included) in `<mark class="search-mark [search-mark-current]">`. It builds
 * hast elements, never HTML strings; a match that spans two elements is not marked.
 */
export function rehypeMarkMatches(options: { query: string; strong: boolean }) {
  const className = options.strong ? ["search-mark", "search-mark-current"] : ["search-mark"];
  return (tree: HastRoot): void => {
    tree.children = mark(
      tree.children as ElementContent[],
      options.query,
      className,
    ) as HastRoot["children"];
  };
}
