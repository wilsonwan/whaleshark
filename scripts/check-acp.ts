import { defaultAgentId, runAcpCheck } from "./acp-check.ts";

process.exitCode = await runAcpCheck({ agent: process.argv[2] ?? defaultAgentId });
