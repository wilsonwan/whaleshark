import { writeUpdateExamples } from "./android-update-export.ts";

const outPath = process.argv[2];
try {
  if (!outPath || process.argv.length > 3) throw new Error("Expected one argument: <out-file>");
  writeUpdateExamples(outPath);
} catch (error) {
  console.error(`The Android update examples failed: ${(error as Error).message}`);
  process.exitCode = 1;
}
