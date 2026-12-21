// Stub entry for the folder runner tests: opens a FIFO that nobody writes to, five times, so every
// thread of a default pool hangs, and never answers. The FIFO path comes from stdin.
import { open } from "node:fs/promises";

let text = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => {
  text += c;
});
process.stdin.on("end", () => {
  const { path } = JSON.parse(text);
  for (let i = 0; i < 5; i += 1) open(path).catch(() => undefined);
  setInterval(() => undefined, 1000);
});
