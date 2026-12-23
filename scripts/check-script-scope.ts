import { parseArgs } from "node:util";
import { checkScriptScope } from "./script-scope-check.ts";

try {
  parseArgs({ options: {}, strict: true });
} catch (error) {
  console.error(`${(error as Error).message}\nUsage: node scripts/check-script-scope.ts`);
  process.exit(2);
}

try {
  await checkScriptScope((line) => console.log(line));
  console.log("The script scope check passed.");
} catch (error) {
  console.error(`The script scope check failed: ${(error as Error).message}`);
  process.exitCode = 1;
}
