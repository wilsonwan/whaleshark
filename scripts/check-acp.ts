import { parseArgs } from "node:util";
import { defaultAgentId, runAcpCheck } from "./acp-check.ts";

const { values, positionals } = parseArgs({
  options: { usage: { type: "boolean" }, approvals: { type: "boolean" } },
  allowPositionals: true,
});
if (positionals.length > 1 || (values.approvals && values.usage))
  throw new Error("Usage: node scripts/check-acp.ts [agent] [--approvals | --usage]");
process.exitCode = await runAcpCheck({
  agent: positionals[0] ?? defaultAgentId,
  approvals: values.approvals,
  usage: values.usage,
});
