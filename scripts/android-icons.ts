import { writeIcons } from "./android-icons-convert.ts";

const outPath = process.argv[2];
try {
  if (!outPath || process.argv.length > 3) throw new Error("Expected one argument: <out-file>");
  await writeIcons(outPath);
} catch (error) {
  console.error(`The Android icons failed: ${(error as Error).message}`);
  process.exitCode = 1;
}
