import { runOpenCodeCheck } from "./opencode-check.ts";

const selection = process.argv[2];
if (selection !== undefined && selection !== "--approvals" && selection !== "--conversation")
  throw new Error("Use --approvals, --conversation or omit the selection.");
process.exitCode = await runOpenCodeCheck(
  selection === "--approvals",
  selection === "--conversation",
);
