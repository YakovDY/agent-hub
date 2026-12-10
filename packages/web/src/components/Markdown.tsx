import type { ReactNode } from "react";
import ReactMarkdown, { type Components, type UrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";
import { t } from "../i18n/uk.ts";
import { rehypeHighlightCode, remarkDropComments, remarkLineBreaks } from "./markdown-plugins.ts";
import { rehypeMarkMatches } from "./search-mark.ts";

/** URL schemes a link may keep (AD-48); everything else, relative URLs included, is dropped. */
const SAFE_URL = /^(https?|mailto):/i;

/** Keeps `http`, `https` and `mailto` URLs; anything else loses its URL (inert). */
export const safeUrl: UrlTransform = (url) => (SAFE_URL.test(url.trim()) ? url.trim() : null);

const components: Components = {
  /** Links open only on click, in a new tab, without opener or referrer; no URL → plain text. */
  a({ href, children }) {
    if (typeof href !== "string" || href === "") {
      return <span className="md-link-inert">{children}</span>;
    }
    return (
      <a href={href} target="_blank" rel="noopener noreferrer">
        {children}
      </a>
    );
  },
  /** Images are never fetched: their alt text and URL show as text. */
  img({ alt, src }) {
    const label = t("markdown.image", { alt: alt ?? "" });
    return (
      <span className="md-image" title={typeof src === "string" ? src : undefined}>
        [{label}]
      </span>
    );
  },
};

/**
 * The one Markdown renderer for agent content (AD-48): raw HTML shows as text, never as markup;
 * URL schemes limited to `http`, `https` and `mailto`; links open only on click with
 * `noopener noreferrer`; Markdown images are never fetched. GitHub-flavoured Markdown (tables,
 * strikethrough, task lists, autolinks, footnotes), fenced code highlighted with lowlight
 * (FB-4), and HTML comments dropped (FB-6).
 */
export function Markdown({
  text,
  breaks = false,
  highlight = null,
}: {
  text: string;
  /** FB-21: render every single newline as a line break (conversation messages). */
  breaks?: boolean;
  /** FB-42: mark every case-insensitive match of `query`; `strong` for the current match. */
  highlight?: { query: string; strong: boolean } | null;
}): ReactNode {
  return (
    <div className="markdown">
      <ReactMarkdown
        skipHtml={false}
        remarkPlugins={
          breaks
            ? [remarkGfm, remarkDropComments, remarkLineBreaks]
            : [remarkGfm, remarkDropComments]
        }
        rehypePlugins={
          highlight === null
            ? [rehypeHighlightCode]
            : [rehypeHighlightCode, [rehypeMarkMatches, highlight]]
        }
        urlTransform={safeUrl}
        components={components}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}
