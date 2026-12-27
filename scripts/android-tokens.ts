import { kotlinPresets } from "./android-colours.ts";
import { fileURLToPath } from "node:url";
import { writeTokens } from "./android-tokens-convert.ts";

const outPath = process.argv[2];
try {
  if (!outPath || process.argv.length > 3) throw new Error("Expected one argument: <out-file>");
  const skipped = writeTokens(
    fileURLToPath(new URL("../apps/web/src/theme/tokens.css", import.meta.url)),
    outPath,
    kotlinPresets(),
  );
  console.log(`Skipped, as they are not a colour pair: ${skipped.join(", ")}`);
} catch (error) {
  console.error(`The Android tokens failed: ${(error as Error).message}`);
  process.exitCode = 1;
}
