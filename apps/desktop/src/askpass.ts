import { connect } from "node:net";
import { ask } from "./ssh/askpass-client.ts";

function fail(): never {
  process.exit(1);
}
process.exitCode = 1;
ask(process.env, process.argv.slice(2), process.platform, connect).then((answer) => {
  if (answer === undefined) return fail();
  process.stdout.on("error", fail);
  process.stdout.write(answer + "\n", (error) => process.exit(error ? 1 : 0));
}, fail);
