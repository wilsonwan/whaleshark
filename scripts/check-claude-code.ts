import { steerPriority } from "../apps/server/src/claude-code-input.ts";
import { interruptOptions } from "../apps/server/src/claude-code.ts";
import { runClaudeCodeCheck } from "./claude-code-check.ts";

process.exitCode = await runClaudeCodeCheck({
  usageOnly: process.argv.includes("--usage"),
  adapter: { steerPriority, interruptOptions },
});
