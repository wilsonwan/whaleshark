import { runCli } from "./cli.ts";
import { testSetups } from "./test-setups.ts";

// The entry tests start when they need a server built from something other than the real setup.
// Its first argument names one of the test setups; the rest is a server command, as for the
// production entry.
const [name, ...args] = process.argv.slice(2);
const setup = name === undefined ? undefined : testSetups[name];
if (setup === undefined) {
  process.stderr.write(`Name one of the test setups: ${Object.keys(testSetups).join(", ")}\n`);
  process.exitCode = 2;
} else {
  await runCli(args, setup);
}
