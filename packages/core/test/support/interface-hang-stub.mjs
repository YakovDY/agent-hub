// A reader of one's own interface whose first file call never returns (FB-106): it reports that
// it started, then blocks its only thread like a synchronous call on a dead network disk.
process.on("message", () => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
});
process.send({ ready: true });
