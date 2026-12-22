/**
 * FB-105: `setup`, `update` and `update-run` follow the terminal's `HTTPS_PROXY` and `NO_PROXY`
 * (as `fetch` alone does not). The hub's own addresses are always left out. Only HTTPS goes
 * through the proxy, so the admin socket and the core on this computer are never sent to it.
 */
import http from "node:http";

const LOCAL = "localhost,127.0.0.1,::1";

export const PROXY_COMMANDS: readonly string[] = ["setup", "update", "update-run"];

/** The variables given to Node, or null when the terminal names no proxy. */
export function proxyEnv(env: NodeJS.ProcessEnv): Record<string, string> | null {
  const proxy = env.https_proxy || env.HTTPS_PROXY;
  if (!proxy) return null;
  const none = [env.no_proxy || env.NO_PROXY, LOCAL].filter(Boolean).join(",");
  return { https_proxy: proxy, HTTPS_PROXY: proxy, no_proxy: none, NO_PROXY: none };
}

export function useTerminalProxy(env: NodeJS.ProcessEnv = process.env): (() => void) | null {
  const chosen = proxyEnv(env);
  const set = (http as { setGlobalProxyFromEnv?: (env: Record<string, string>) => () => void })
    .setGlobalProxyFromEnv;
  if (chosen === null || set === undefined) return null;
  try {
    return set(chosen);
  } catch {
    return null; // an address Node does not understand: go on without it
  }
}
