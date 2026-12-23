import { connect } from "node:net";
import { ask, isLead, lead } from "./ssh/askpass-client.ts";

function fail(): never {
  process.exit(1);
}
process.exitCode = 1;
const args = process.argv.slice(2);
if (isLead(args)) {
  const socket = lead(process.env, process.platform, connect);
  if (!socket) fail();
  socket.on("error", fail);
  socket.on("close", () => process.stdout.write("", () => process.exit(0)));
  process.stdout.on("error", fail);
  process.stdin.on("error", fail);
  process.stdin.pipe(socket).pipe(process.stdout);
} else
  ask(process.env, args, process.platform, connect).then((answer) => {
    if (answer === undefined) return fail();
    process.stdout.on("error", fail);
    process.stdout.write(answer + "\n", (error) => process.exit(error ? 1 : 0));
  }, fail);
