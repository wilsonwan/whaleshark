import { parseArgs } from "node:util";
import { buildIdPattern } from "../apps/server/src/bundle/version.ts";
import { nodeCacheDir, readNodeRuntime } from "./node-runtime.ts";
import { buildServerBundle, checkoutRoot, defaultBundleDir, platformKey } from "./server-bundle.ts";

const usage = "Usage: node scripts/bundle-server.ts [--build <id>]";

let buildId: string | undefined;
try {
  ({
    values: { build: buildId },
  } = parseArgs({ options: { build: { type: "string" } }, strict: true, allowPositionals: false }));
} catch (error) {
  console.error(`${(error as Error).message}\n${usage}`);
  process.exit(2);
}

if (buildId !== undefined && !buildIdPattern.test(buildId)) {
  console.error(`The build id is 1 to 40 characters of 0-9, A-Z, a-z, . and -\n${usage}`);
  process.exit(2);
}

const runtime = readNodeRuntime();
const download = runtime.platforms[platformKey];
if (!download) throw new Error(`node-runtime.json has no ${platformKey}`);
try {
  const result = await buildServerBundle({
    checkout: checkoutRoot,
    outDir: defaultBundleDir,
    buildId,
    node: { ...download, version: runtime.version },
    cacheDir: nodeCacheDir(),
    log: console.log,
  });
  console.log(
    `Built ${result.dir}: version ${result.version}, ${result.manifest.files.length + 1} files`,
  );
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
