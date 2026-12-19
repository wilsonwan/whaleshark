import { runOpenCodeCheck } from "./opencode-check.ts";

const selection = process.argv[2];
if (
  selection !== undefined &&
  selection !== "--approvals" &&
  selection !== "--conversation" &&
  selection !== "--tools" &&
  selection !== "--usage"
)
  throw new Error("Use --approvals, --conversation, --usage, --tools or omit the selection.");
process.exitCode = await runOpenCodeCheck(selection);
