import { runDictationCheck } from "./dictation-check.ts";

process.exitCode = await runDictationCheck(process.argv.slice(2));
