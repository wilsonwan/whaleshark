import { runCli } from "./cli.ts";
import { testSetups } from "./test-setups.ts";

const [name, ...args] = process.argv.slice(2);
const setup = name === undefined ? undefined : testSetups[name];

if (setup === undefined) {
  process.stderr.write(`Name one of the test setups: ${Object.keys(testSetups).join(", ")}\n`);
  process.exitCode = 2;
} else {
  await runCli(args, setup);
}
