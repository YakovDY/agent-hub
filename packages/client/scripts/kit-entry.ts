/** `hub-client.js` of the start kit: the main entry of the library and nothing else. */
// Must stay the first import: zod reads `jitless` when a schema is built, and the core serves an
// own interface under a CSP without `'unsafe-eval'`.
import "./kit-jitless.ts";

export * from "../src/index.ts";
