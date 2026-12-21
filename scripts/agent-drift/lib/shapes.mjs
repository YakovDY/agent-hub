// Shapes: a value reduced to its keys and kinds, so that a probe never keeps content.
// `shapeOf` keeps object keys (sorted) and kinds ("string", "number", ...); arrays hold one merged element shape.

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

function kindName(shape) {
  if (Array.isArray(shape)) return "array";
  if (isObject(shape)) return "object";
  return shape;
}

export function shapeOf(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) {
    return value.length === 0 ? [] : [value.map(shapeOf).reduce(mergeShapes)];
  }
  if (isObject(value)) {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, shapeOf(value[key])]),
    );
  }
  return typeof value;
}

/** Two shapes of the same thing seen twice: keys are united, differing kinds become `a|b`. */
export function mergeShapes(a, b) {
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length === 0) return b;
    if (b.length === 0) return a;
    return [mergeShapes(a[0], b[0])];
  }
  if (isObject(a) && isObject(b)) {
    const out = {};
    for (const key of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
      out[key] = key in a && key in b ? mergeShapes(a[key], b[key]) : (a[key] ?? b[key]);
    }
    return out;
  }
  if (JSON.stringify(a) === JSON.stringify(b)) return a;
  const kinds = new Set([a, b].flatMap((s) => kindName(s).split("|")));
  return [...kinds].sort().join("|");
}

/**
 * What differs between a recorded shape and a current one, as `{path, change, from?, to?}` rows with
 * change `added`, `removed` or `changed` (a kind or a text leaf differs). Empty arrays are no evidence.
 */
export function compareShapes(base, current, path = "") {
  const out = [];
  if (isObject(base) && isObject(current)) {
    for (const key of [...new Set([...Object.keys(base), ...Object.keys(current)])].sort()) {
      const at = path === "" ? key : `${path}.${key}`;
      if (!(key in current)) out.push({ path: at, change: "removed", from: summary(base[key]) });
      else if (!(key in base)) out.push({ path: at, change: "added", to: summary(current[key]) });
      else out.push(...compareShapes(base[key], current[key], at));
    }
  } else if (Array.isArray(base) && Array.isArray(current)) {
    if (base.length > 0 && current.length > 0) {
      out.push(...compareShapes(base[0], current[0], `${path}[]`));
    }
  } else if (JSON.stringify(base) !== JSON.stringify(current)) {
    out.push({ path, change: "changed", from: summary(base), to: summary(current) });
  }
  return out;
}

function summary(shape) {
  return typeof shape === "string" ? shape : kindName(shape);
}
