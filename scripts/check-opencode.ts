import { runOpenCodeCheck } from "./opencode-check.ts";

const selection = process.argv[2];
if (
  selection !== undefined &&
  selection !== "--approvals" &&
  selection !== "--conversation" &&
  selection !== "--usage"
)
  throw new Error("Use --approvals, --conversation, --usage or omit the selection.");
process.exitCode = await runOpenCodeCheck(selection);
