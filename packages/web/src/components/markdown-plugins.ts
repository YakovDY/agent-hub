import type { Element, ElementContent, Root as HastRoot } from "hast";
import bash from "highlight.js/lib/languages/bash";
import css from "highlight.js/lib/languages/css";
import diff from "highlight.js/lib/languages/diff";
import go from "highlight.js/lib/languages/go";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import markdown from "highlight.js/lib/languages/markdown";
import php from "highlight.js/lib/languages/php";
import plaintext from "highlight.js/lib/languages/plaintext";
import python from "highlight.js/lib/languages/python";
import rust from "highlight.js/lib/languages/rust";
import sql from "highlight.js/lib/languages/sql";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";
import { createLowlight } from "lowlight";
import type { Root as MdastRoot, Parent } from "mdast";

const lowlight = createLowlight({
  bash,
  typescript,
  javascript,
  json,
  xml,
  css,
  yaml,
  markdown,
  diff,
  python,
  php,
  sql,
  go,
  rust,
  plaintext,
});

const COMMENT = /<!--(?:-?>|[\s\S]*?-->)/g;

function dropComments(parent: Parent): void {
  const kept = [];
  for (const child of parent.children) {
    if (child.type === "html") {
      const rest = child.value.replace(COMMENT, "");
      if (rest === child.value) {
        kept.push(child);
      } else if (rest.trim() !== "") {
        kept.push({ ...child, value: rest });
      }
      continue;
    }
    if ("children" in child && Array.isArray(child.children)) {
      dropComments(child as Parent);
    }
    kept.push(child);
  }
  parent.children = kept as Parent["children"];
}

/** FB-6: removes HTML comments from the Markdown tree; code and inline code are untouched. */
export function remarkDropComments() {
  return (tree: MdastRoot): void => {
    dropComments(tree);
  };
}

function splitBreaks(parent: Parent): void {
  const out = [];
  for (const child of parent.children) {
    if (child.type === "text" && child.value.includes("\n")) {
      const parts = child.value.split(/[ \t]*\n[ \t]*/);
      parts.forEach((part, i) => {
        if (i > 0) out.push({ type: "break" as const });
        if (part !== "") out.push({ type: "text" as const, value: part });
      });
      continue;
    }
    if ("children" in child && Array.isArray(child.children)) {
      splitBreaks(child as Parent);
    }
    out.push(child);
  }
  parent.children = out as Parent["children"];
}

/** FB-21: every newline inside text becomes a line break; code and inline code are untouched. */
export function remarkLineBreaks() {
  return (tree: MdastRoot): void => {
    splitBreaks(tree);
  };
}

function textOf(nodes: ElementContent[]): string {
  let out = "";
  for (const n of nodes) {
    if (n.type === "text") out += n.value;
    else if (n.type === "element") out += textOf(n.children);
  }
  return out;
}

function walk(node: HastRoot | Element): void {
  for (const child of node.children) {
    if (child.type !== "element") continue;
    if (child.tagName === "pre") {
      const code = child.children.find(
        (c): c is Element => c.type === "element" && c.tagName === "code",
      );
      if (code) highlight(code);
    } else {
      walk(child);
    }
  }
}

function highlight(code: Element): void {
  const classes = code.properties?.className;
  if (!Array.isArray(classes)) return;
  const tag = classes.find((c) => typeof c === "string" && c.startsWith("language-"));
  if (typeof tag !== "string") return;
  const lang = tag.slice("language-".length);
  try {
    if (!lowlight.registered(lang)) return;
    const result = lowlight.highlight(lang, textOf(code.children));
    code.children = result.children as ElementContent[];
    code.properties = { ...code.properties, className: ["hljs", ...classes] };
  } catch {
    // a highlighter error leaves the block plain
  }
}

/** FB-4: highlights fenced code of a registered language with lowlight (hast, no raw HTML). */
export function rehypeHighlightCode() {
  return (tree: HastRoot): void => {
    walk(tree);
  };
}
