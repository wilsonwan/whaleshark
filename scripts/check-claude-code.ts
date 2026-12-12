import { runClaudeCodeCheck } from "./claude-code-check.ts";

process.exitCode = await runClaudeCodeCheck({ usageOnly: process.argv.includes("--usage") });
