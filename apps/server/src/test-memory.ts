const collect = globalThis.gc;
if (process.send && collect) {
  process.on("message", (message) => {
    if (message !== "retainedBytes") return;
    // V8 can account for external memory freed by a collection on the following collection.
    collect();
    collect();
    const { heapUsed, external } = process.memoryUsage();
    process.send?.(heapUsed + external);
  });
  process.channel?.unref();
}
