import { fileURLToPath } from "node:url";
import { installAndroidSdk } from "./android-sdk-install.ts";

try {
  const installed = installAndroidSdk({
    env: process.env,
    versionsPath: fileURLToPath(
      new URL("../apps/android/gradle/libs.versions.toml", import.meta.url),
    ),
  });
  console.log(`Installed Android SDK packages:\n${installed.join("\n")}`);
} catch (error) {
  console.error(`The Android SDK install failed: ${(error as Error).message}`);
  process.exitCode = 1;
}
