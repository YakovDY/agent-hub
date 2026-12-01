import type { ReactNode } from "react";
import ReactMarkdown, { type Components, type UrlTransform } from "react-markdown";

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
    const label = alt ? `image: ${alt}` : "image";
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
 * `noopener noreferrer`; Markdown images are never fetched.
 */
export function Markdown({ text }: { text: string }): ReactNode {
  return (
    <div className="markdown">
      <ReactMarkdown skipHtml={false} urlTransform={safeUrl} components={components}>
        {text}
      </ReactMarkdown>
    </div>
  );
}
