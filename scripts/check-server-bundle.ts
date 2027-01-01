import { checkServerBundle, parseCheckArgs } from "./server-bundle-check.ts";

const args = parseCheckArgs(process.argv.slice(2));
if (typeof args === "string") {
  console.error(
    `${args}\nUsage: node scripts/check-server-bundle.ts [--platform linux-x64|linux-arm64|win32-x64] [--bundle <folder>]`,
  );
  process.exit(2);
}
try {
  await checkServerBundle({ bundle: args.bundle, platform: args.platform, log: console.log });
  console.log("The bundle passed every check");
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
