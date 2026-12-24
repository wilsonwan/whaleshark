import { runDeepTests } from "./deep-tests.ts";

process.exitCode = await runDeepTests(process.argv.slice(2));
