import { runCodexCheck } from "./codex-check.ts";

const args = process.argv.slice(2);
if (args.length > 1 || (args.length === 1 && args[0] !== "conversation" && args[0] !== "approvals"))
  throw new Error("Use check-codex.ts [conversation|approvals]");
process.exitCode = await runCodexCheck({
  conversation: args[0] === "conversation",
  approvals: args[0] === "approvals",
});
