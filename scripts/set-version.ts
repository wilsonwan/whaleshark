import { setVersion } from "./release-version.ts";

try {
  if (process.argv.length !== 3) throw new Error("Usage: pnpm version:set <version>");
  setVersion(process.argv[2]);
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
