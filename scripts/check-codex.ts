import { runCodexCheck } from "./codex-check.ts";

const args = process.argv.slice(2);
if (
  args.length > 1 ||
  (args.length === 1 &&
    args[0] !== "conversation" &&
    args[0] !== "approvals" &&
    args[0] !== "usage" &&
    args[0] !== "subagents" &&
    args[0] !== "tools")
)
  throw new Error("Use check-codex.ts [conversation|approvals|tools|usage|subagents]");
process.exitCode = await runCodexCheck({
  conversation: args[0] === "conversation",
  subagents: args[0] === "subagents",
  usage: args[0] === "usage",
  tools: args[0] === "tools",
  approvals: args[0] === "approvals",
});
