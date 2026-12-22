/**
 * Runs code of the interface so that its error stops nothing of the library: a `render` that
 * throws once must not end the live data or a sign-in. The error is reported like any uncaught one.
 */
export function callSafely(run: () => void): void {
  try {
    run();
  } catch (error) {
    if (typeof globalThis.reportError === "function") globalThis.reportError(error);
    else console.error(error);
  }
}

/** Calls every listener, each one on its own (`callSafely`). */
export function callAll<A extends unknown[]>(
  listeners: Iterable<(...args: A) => void>,
  ...args: A
): void {
  for (const listener of listeners) callSafely(() => listener(...args));
}
