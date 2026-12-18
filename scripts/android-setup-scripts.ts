import { join } from "node:path";
import { appVersion } from "./release-version.ts";
import { exportSetup } from "./android-setup-export.ts";
import { exportExamples } from "./android-setup-examples.ts";

const [, , variant, output, list] = process.argv;
if (!output || (variant !== "main" && variant !== "test") || process.argv.length > 5)
  throw new Error("Expected main or test, output directory and optional release list");
if (variant === "main")
  exportSetup(output, list, appVersion(join(import.meta.dirname, "../apps/android/version.txt")));
else exportExamples(output, list);
