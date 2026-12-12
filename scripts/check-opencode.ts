import { runOpenCodeCheck } from "./opencode-check.ts";

process.exitCode = await runOpenCodeCheck();
