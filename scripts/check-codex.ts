import { runCodexCheck } from "./codex-check.ts";

process.exitCode = await runCodexCheck();
