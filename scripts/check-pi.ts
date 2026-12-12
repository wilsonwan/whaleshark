import { runPiCheck } from "./pi-check.ts";

process.exitCode = await runPiCheck(
  process.argv[2] === "--conversation",
  process.argv[2] === "--tools",
);
