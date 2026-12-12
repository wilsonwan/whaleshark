import { runSetupCheck } from "./agent-setup-check.ts";

process.exitCode = await runSetupCheck(process.argv.slice(2));
