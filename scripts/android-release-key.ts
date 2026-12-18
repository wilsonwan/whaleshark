import { exportReleaseKey } from "./android-release-key-export.ts";

const assets = process.argv[2];
try {
  if (!assets || process.argv.length > 3) throw new Error("Expected one argument: <assets-folder>");
  exportReleaseKey(assets);
} catch (error) {
  console.error(`The Android release key failed: ${(error as Error).message}`);
  process.exitCode = 1;
}
