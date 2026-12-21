import { readNextNightly } from "./nightly-version.ts";
import { repositoryVersion } from "./release-version.ts";

try {
  if (process.argv.length !== 2) throw new Error("Usage: node scripts/next-nightly.ts");
  console.log(readNextNightly(repositoryVersion(), new Date()));
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
