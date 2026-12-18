import { steerPriority } from "../apps/server/src/claude-code-input.ts";
import { interruptOptions } from "../apps/server/src/claude-code.ts";
import { runClaudeCodeCheck } from "./claude-code-check-runner.ts";

if (process.argv[2] === "--tools") {
  const { runToolsCheck } = await import("./claude-code-tools-check.ts");
  process.exitCode = await runToolsCheck();
} else {
  process.exitCode = await runClaudeCodeCheck({
    usageOnly: process.argv.includes("--usage"),
    subagentsOnly: process.argv.includes("--subagents"),
    adapter: { steerPriority, interruptOptions },
  });
}
