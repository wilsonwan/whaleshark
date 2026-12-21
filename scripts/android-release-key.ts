import { join } from "node:path";
import { exportReleaseKey } from "./android-release-key-export.ts";
import { releaseKind } from "./release-manifest.ts";
import { appVersion, buildVersion } from "./release-version.ts";

const assets = process.argv[2];
try {
  if (!assets || process.argv.length > 3) throw new Error("Expected one argument: <assets-folder>");
  const repository = appVersion(join(import.meta.dirname, "../apps/android/version.txt"));
  exportReleaseKey(assets, releaseKind(buildVersion(repository, process.env)));
} catch (error) {
  console.error(`The Android release key failed: ${(error as Error).message}`);
  process.exitCode = 1;
}
