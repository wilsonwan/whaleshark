import { parseReleaseArgs, releaseUsage, writeServerRelease } from "./server-release.ts";

const folders = parseReleaseArgs(process.argv.slice(2));
if (typeof folders === "string") {
  console.error(`${folders}. ${releaseUsage}`);
  process.exit(2);
}
try {
  const { path } = writeServerRelease(folders);
  console.log(`Wrote ${path}`);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
