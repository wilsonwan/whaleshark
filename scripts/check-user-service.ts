import { defaultServiceContext } from "../apps/server/src/service.ts";
import { checkUserService } from "./user-service-check.ts";

try {
  await checkUserService(defaultServiceContext(), (line) => console.log(line));
  console.log("The user service check passed.");
} catch (error) {
  console.error(`The user service check failed: ${(error as Error).message}`);
  process.exitCode = 1;
}
