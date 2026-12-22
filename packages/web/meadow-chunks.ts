/**
 * Chunk group of PixiJS and its own dependencies (AD-83): every module lands in a
 * `meadow-pixi*` chunk, so `csp:scan` can tell PixiJS's pinned `Function(` sites from the rest
 * of the client (AD-84) and the phone entry never loads them.
 */
export const MEADOW_PIXI_GROUP = {
  name: "meadow-pixi",
  test: /[\\/]node_modules[\\/](pixi\.js|@pixi|earcut|eventemitter3|colord|tiny-lru|ismobilejs|gifuct-js|@xmldom|parse-svg-path)[\\/]/,
};

/**
 * zod, the module that turns its eval probe off, and the contract's schemas in one chunk, in the
 * order they are imported. With the setting in the entry's own chunk the schemas of a shared chunk
 * were built before it, and the browser reported the probe as a CSP violation on every load.
 */
export const SCHEMAS_GROUP = {
  name: "schemas",
  test: /[\\/]node_modules[\\/]zod[\\/]|[\\/]zod-jitless\.ts$|[\\/]packages[\\/]contract[\\/]/,
};

/**
 * Vite's dynamic-import helper is shared by every lazy chunk of the client; kept out of the
 * PixiJS group so the main entry never imports from (and so never loads) `meadow-pixi*`.
 */
export const PRELOAD_HELPER_GROUP = {
  name: "preload-helper",
  test: /preload-helper/,
  priority: 10,
};
