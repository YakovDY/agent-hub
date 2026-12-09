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
 * Vite's dynamic-import helper is shared by every lazy chunk of the client; kept out of the
 * PixiJS group so the main entry never imports from (and so never loads) `meadow-pixi*`.
 */
export const PRELOAD_HELPER_GROUP = {
  name: "preload-helper",
  test: /preload-helper/,
  priority: 10,
};
