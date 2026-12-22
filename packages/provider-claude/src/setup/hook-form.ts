/**
 * Which hook command form `settings.json` gets on this OS (FB-82 X2): darwin and linux keep
 * the POSIX `sh` shim as a command string; win32 has no `sh`, so it gets the Node shim in
 * exec form (`command` = node, `args` = [shim.mjs, Event, maxTimeSec, stateDir]).
 */
export type HookForm = { kind: "posix" } | { kind: "node"; nodePath: string };

export const POSIX_FORM: HookForm = { kind: "posix" };

export function hookForm(options: { platform: string; nodePath: string }): HookForm {
  return options.platform === "win32" ? { kind: "node", nodePath: options.nodePath } : POSIX_FORM;
}

/**
 * The line of `hook.url` when the core could not make its hook socket: the scripts send nothing.
 * Not a bare word: a script of an older version would take that for a host name.
 */
export const HOOKS_OFF = "unix:off";
