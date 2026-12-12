import { runOpenCodeCheck } from "./opencode-check.ts";

const selection = process.argv[2];
if (selection !== undefined && selection !== "--approvals")
  throw new Error("Use --approvals or omit the selection.");
process.exitCode = await runOpenCodeCheck(selection === "--approvals");
