import { checkCloudDictation } from "./cloud-dictation-check.ts";

try {
  console.log(await checkCloudDictation(process.argv.slice(2)));
} catch (error) {
  console.error(error instanceof Error ? error.message : "The cloud dictation check failed.");
  process.exitCode = 1;
}
