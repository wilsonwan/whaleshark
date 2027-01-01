import { runWindowsTests } from "./windows-tests.ts";

process.exitCode = await runWindowsTests(process.argv.slice(2), process.platform);
