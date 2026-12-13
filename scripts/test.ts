import { runTests } from "./test-runner.ts";

process.exitCode = await runTests(process.argv.slice(2));
