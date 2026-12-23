import { reportFailure } from "./check-failure.ts";
import { fstatSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const argv = process.argv.slice(2);

function hasExtensionPipe(): boolean {
  try {
    return fstatSync(3).isSocket();
  } catch (caught) {
    if ((caught as NodeJS.ErrnoException).code !== "EBADF") throw caught;
    return false;
  }
}

function answerFast([version, auth, script, ...args]: string[]): boolean {
  if (process.env.WHALESHARK_NO_FAST_PATH === "1" || hasExtensionPipe()) return false;
  if (args.length === 1 && args[0] === "--version") {
    if (version === "hang") setInterval(() => {}, 60000);
    else console.log(version);
    return true;
  }
  if (
    args.length === 4 &&
    args[0] === "auth" &&
    args[1] === "check" &&
    args[2] === "--provider" &&
    args[3] === "example"
  ) {
    if (process.cwd() !== process.env.HOME) process.exitCode = 99;
    else if (auth === "-1") setInterval(() => {}, 60000);
    else process.exitCode = Number(auth);
    console.log("synthetic-private-auth-output");
    return true;
  }
  if (args.length === 2 && args[0] === "update" && args[1] === "--models") {
    if (script === "late-hang") setInterval(() => {}, 60000);
    else if (script === "late-fail") process.exitCode = 1;
    else if (script === "late") writeFileSync(join(process.env.HOME!, "pi-newest-models"), "");
    return true;
  }
  return false;
}

if (!answerFast(argv)) {
  const { runStandIn } = await import("./pi-scripts.ts");
  try {
    await runStandIn(argv);
  } catch (caught) {
    reportFailure("Running the Pi stand-in", caught);
    console.error("The Pi stand-in failed.");
    process.exitCode = 1;
  }
}
