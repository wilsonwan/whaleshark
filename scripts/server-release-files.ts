import { checkVersion } from "./release-version.ts";
import { parseReleaseArgs, releaseUsage, writeServerRelease } from "./server-release.ts";

const folders = parseReleaseArgs(process.argv.slice(2));
if (typeof folders === "string") {
  console.error(`${folders}. ${releaseUsage}`);
  process.exit(2);
}
try {
  const { path, release } = writeServerRelease(folders);
  if (process.env.RELEASE_VERSION !== undefined)
    checkVersion(process.env.RELEASE_VERSION, release.version);
  console.log(`Wrote ${path}`);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
