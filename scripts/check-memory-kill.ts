import { parseArgs } from "node:util";
import { defaultServiceContext } from "../apps/server/src/service.ts";
import { checkMemoryKill } from "./memory-kill-check.ts";

try {
  parseArgs({ options: {}, strict: true });
} catch (error) {
  console.error(`${(error as Error).message}\nUsage: node scripts/check-memory-kill.ts`);
  process.exit(2);
}

try {
  await checkMemoryKill(defaultServiceContext(), (line) => console.log(line));
  console.log("The memory kill check passed.");
} catch (error) {
  console.error(`The memory kill check failed: ${(error as Error).message}`);
  process.exitCode = 1;
}
