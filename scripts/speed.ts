import { runSpeed } from "./speed-command.ts";

process.exitCode = await runSpeed(process.argv.slice(2));
