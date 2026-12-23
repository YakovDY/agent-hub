/**
 * The plugin's logger (FB-94): every line leaves as a `log` event and the core writes it. Fields
 * hold ids, states, codes and numbers; the core drops a string that is no code.
 */
import type { EventData } from "@agent-hub/contract/provider/v2";
import type { LogFields, Logger, LogLevel } from "@agent-hub/platform/log";

export function eventLogger(emit: (data: EventData<"log">) => void): Logger {
  const write = (level: LogLevel, event: string, fields?: LogFields): void => {
    const given = Object.entries(fields ?? {}).filter(([, value]) => value !== undefined);
    emit({ level, event, ...(given.length > 0 ? { fields: Object.fromEntries(given) } : {}) });
  };
  return {
    debug: (event, fields) => write("debug", event, fields),
    info: (event, fields) => write("info", event, fields),
    warn: (event, fields) => write("warn", event, fields),
    error: (event, fields) => write("error", event, fields),
    // A plugin never decides the process's exit: there is no stderr-only line for it.
    stderrOnly: (level, event, fields) => write(level, event, fields),
  };
}
