import { writeExport } from "./android-protocol-export.ts";

const outPath = process.argv[2];
try {
  if (!outPath || process.argv.length > 3) throw new Error("Expected one argument: <out-file>");
  writeExport(outPath);
} catch (error) {
  console.error(`The Android protocol examples failed: ${(error as Error).message}`);
  process.exitCode = 1;
}
