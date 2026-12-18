import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { defaultServiceContext } from "../apps/server/src/service.ts";
import { checkUserService, type CheckedServer } from "./user-service-check.ts";

let server: CheckedServer;
try {
  const { values } = parseArgs({ options: { bundle: { type: "string" } }, strict: true });
  server =
    values.bundle === undefined
      ? { kind: "checkout" }
      : { kind: "bundle", dir: resolve(values.bundle) };
} catch (error) {
  console.error(
    `${(error as Error).message}\nUsage: node scripts/check-user-service.ts [--bundle <folder>]`,
  );
  process.exit(2);
}

try {
  await checkUserService(defaultServiceContext(), (line) => console.log(line), server);
  console.log("The user service check passed.");
} catch (error) {
  console.error(`The user service check failed: ${(error as Error).message}`);
  process.exitCode = 1;
}
