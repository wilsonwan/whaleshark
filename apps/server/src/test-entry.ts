import { runCli } from "./cli.ts";
import { testSetups } from "./test-setups.ts";

const [name, ...args] = process.argv.slice(2);
const setup = name === undefined ? undefined : testSetups[name];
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

if (setup === undefined) {
  process.stderr.write(`Name one of the test setups: ${Object.keys(testSetups).join(", ")}\n`);
  process.exitCode = 2;
} else {
  await runCli(args, setup);
}
