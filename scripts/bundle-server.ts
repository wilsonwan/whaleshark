import { videoProgram } from "../apps/server/src/devices/video-program.ts";
import { nodeCacheDir, readNodeRuntime } from "./node-runtime.ts";
import { buildServerBundle, bundleDir, checkoutRoot, parseBundleArgs } from "./server-bundle.ts";

const args = parseBundleArgs(process.argv.slice(2));
if (typeof args === "string") {
  console.error(
    `${args}\nUsage: node scripts/bundle-server.ts [--platform linux-x64|linux-arm64|win32-x64] [--build <id>] [--way <folder>]`,
  );
  process.exit(2);
}

const runtime = readNodeRuntime();
const download = runtime.platforms[args.platform];
const library = runtime.library.platforms[args.platform];
const patchelf = runtime.patchelf.platforms[args.platform];
if (!download || (!args.platform.startsWith("win32-") && (!library || !patchelf)))
  throw new Error(`node-runtime.json has no ${args.platform}`);
try {
  const result = await buildServerBundle({
    checkout: checkoutRoot,
    outDir: bundleDir(args.platform),
    platform: args.platform,
    buildId: args.buildId,
    way: args.way,
    env: process.env,
    node: { ...download, version: runtime.version },
    library,
    patchelf,
    videoProgram,
    cacheDir: nodeCacheDir(),
    log: console.log,
  });
  console.log(
    `Built ${result.dir}: version ${result.version}, ${result.manifest.files.length + 1} files`,
  );
  console.log(`Packed ${result.tarball}`);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
