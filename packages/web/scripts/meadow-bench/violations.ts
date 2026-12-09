/** Imported first by the bench entry: records every CSP violation the page raises (AD-84). */
export interface BenchWindow {
  __violations: string[];
  __meadowBench?: BenchResult;
}

export interface BenchResult {
  done: boolean;
  error: string | null;
  count: number;
  drawn: number;
  /** Slimes the scene holds (live plus ending); `drawn` must equal it. */
  live: number;
  frames: number;
  fps: number;
  frameP95: number;
  jsP95: number;
  bakeMax: number;
  bakeCount: number;
  violations: string[];
  /** Lifts and slams the scripted hand made during the measurement (story 3). */
  lifts: number;
  slams: number;
  /** PNG data URL of the canvas, only with `?shot=1`. */
  shot?: string;
}

const w = window as unknown as BenchWindow;
w.__violations = [];
document.addEventListener("securitypolicyviolation", (event) => {
  w.__violations.push(`${event.violatedDirective} ${event.blockedURI} ${event.sourceFile ?? ""}`);
});
window.addEventListener("error", (event) => w.__violations.push(`error: ${event.message}`));
window.addEventListener("unhandledrejection", (event) =>
  w.__violations.push(`rejection: ${String(event.reason)}`),
);
