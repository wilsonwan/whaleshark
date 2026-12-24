import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import { videoProgram } from "../apps/server/src/devices/video-program.ts";
import { nodeCacheDir, readNodeRuntime } from "./node-runtime.ts";
import { nightlyVariable } from "./release-version.ts";
import { buildServerBundle, bundleDir, checkoutRoot } from "./server-bundle.ts";

/** Two releases of this checkout, so one can replace the other. */
export const wslVersions = ["0.0.1-nightly.20260101.1", "0.0.1-nightly.20260101.2"] as const;
export const wslServers = join(checkoutRoot, "apps/server/dist/wsl");

export async function buildWslServers(log: (line: string) => void): Promise<void> {
  const platform = "linux-x64";
  const runtime = readNodeRuntime();
  rmSync(wslServers, { recursive: true, force: true });
  mkdirSync(wslServers, { recursive: true });
  for (const version of wslVersions) {
    const { tarball } = await buildServerBundle({
      checkout: checkoutRoot,
      outDir: bundleDir(platform),
      platform,
      buildId: undefined,
      env: { ...process.env, [nightlyVariable]: version },
      node: { ...runtime.platforms[platform]!, version: runtime.version },
      library: runtime.library.platforms[platform]!,
      patchelf: runtime.patchelf.platforms[platform]!,
      videoProgram,
      cacheDir: nodeCacheDir(),
      log,
    });
    copyFileSync(tarball, join(wslServers, basename(tarball)));
  }
}
