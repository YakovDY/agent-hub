/**
 * FB-24: turns the SDK's command items (as the host frame or the listing run carries them)
 * into API `SessionCommand`s. Pure; nothing is logged.
 */
import type { SessionCommand, SessionCommandKind } from "@agent-hub/contract";
import type { HostSlashCommand } from "@agent-hub/contract/host";

/**
 * Where a command comes from. The SDK item has no source field: Claude Code's own are
 * `builtin`, the rest carry the label it appended to the description (`descriptionEnding`:
 * " (user)", " (project)", " (MCP)", " (claude.ai sync)", " (dynamic workflow)", …); plugin
 * commands are named `plugin:command`, MCP prompts `mcp__server__prompt`.
 */
export function deriveCommandKind(item: HostSlashCommand): SessionCommandKind {
  if (item.builtin === true) return "builtin";
  const ending = (item.descriptionEnding ?? "").trim().toLowerCase();
  if (ending === "(user)") return "user";
  if (ending === "(project)") return "project";
  if (ending === "(mcp)" || item.name.startsWith("mcp__")) return "mcp";
  if (item.name.includes(":")) return "plugin";
  return "other";
}

/** `description` without the label the SDK appended (when it still ends with it). */
export function stripDescriptionEnding(description: string, ending: string | undefined): string {
  if (ending === undefined || ending.length === 0) return description.trim();
  const cut = description.endsWith(ending)
    ? description.slice(0, description.length - ending.length)
    : description;
  return cut.trim();
}

/**
 * The API list, sorted by name; `terminalOnly` is set from init's `terminal_slash_commands`
 * when known (null: not known, the field is left out).
 */
export function deriveCommands(
  items: readonly HostSlashCommand[],
  terminalOnly: readonly string[] | null,
): SessionCommand[] {
  const terminal = terminalOnly === null ? null : new Set(terminalOnly);
  const seen = new Set<string>();
  const out: SessionCommand[] = [];
  for (const item of items) {
    // A name starting with "/" is tolerated; the API names carry none.
    const name = item.name.startsWith("/") ? item.name.slice(1) : item.name;
    if (name.length === 0 || seen.has(name)) continue;
    seen.add(name);
    const command: SessionCommand = {
      name,
      description: stripDescriptionEnding(item.description, item.descriptionEnding),
      kind: deriveCommandKind(item),
    };
    if (item.argumentHint !== undefined && item.argumentHint.length > 0) {
      command.argumentHint = item.argumentHint;
    }
    if (terminal !== null) command.terminalOnly = terminal.has(name) || terminal.has(item.name);
    out.push(command);
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}
