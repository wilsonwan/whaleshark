import { runWay } from "./guest-way-command.ts";

process.exitCode = await runWay(process.argv.slice(2));
