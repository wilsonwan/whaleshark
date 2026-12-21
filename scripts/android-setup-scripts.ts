import { join } from "node:path";
import { appVersion, buildVersion } from "./release-version.ts";
import { exportSetup } from "./android-setup-export.ts";
import { exportExamples } from "./android-setup-examples.ts";

const [, , variant, output, list] = process.argv;
if (!output || (variant !== "main" && variant !== "test") || process.argv.length > 5)
  throw new Error("Expected main or test, output directory and optional release list");
if (variant === "main") {
  const repository = appVersion(join(import.meta.dirname, "../apps/android/version.txt"));
  exportSetup(output, list, buildVersion(repository, process.env));
} else exportExamples(output, list);
