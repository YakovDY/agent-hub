// A few helpers instead of a framework.
//
// The rule of this file, and of any interface: text of an agent goes into the page as text only
// (`textContent`, or a string given to `append`), never as HTML. An interface has all your rights
// in the hub, so markup smuggled in by an agent would have them too.

export const $ = (selector) => document.querySelector(selector);

/** `el("button", { class: "primary", onclick }, "Allow")`; strings become text nodes. */
export function el(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (name.startsWith("on")) node[name] = value;
    else if (value !== false && value !== undefined && value !== null) {
      node.setAttribute(name, value === true ? "" : value);
    }
  }
  node.append(...children.filter((child) => child !== null && child !== undefined));
  return node;
}

/**
 * Makes `parent` hold one node per item, in order, and rebuilds only the nodes whose item looks
 * different now. Live data changes several times a second; without this a button could be
 * replaced just as you press it.
 */
export function keyed(parent, items, { key, looks, build }) {
  const old = new Map([...parent.children].map((node) => [node.dataset.key, node]));
  items.forEach((item, index) => {
    const id = String(key(item));
    const signature = JSON.stringify(looks(item));
    let node = old.get(id);
    if (!node || node.dataset.signature !== signature) {
      const next = build(item);
      next.dataset.key = id;
      next.dataset.signature = signature;
      node?.replaceWith(next);
      node = next;
    }
    old.delete(id);
    if (parent.children[index] !== node) parent.insertBefore(node, parent.children[index] ?? null);
  });
  for (const node of old.values()) node.remove();
}

/** "now", "5 min", "3 h", "2 d": how long ago `time` (an ISO string) was. */
export function age(time) {
  const minutes = Math.floor((Date.now() - Date.parse(time)) / 60_000);
  if (!(minutes >= 1)) return "now";
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 60 * 24) return `${Math.floor(minutes / 60)} h`;
  return `${Math.floor(minutes / 60 / 24)} d`;
}
