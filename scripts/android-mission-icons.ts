import { missionIcons } from "../packages/protocol/src/mission-icons.ts";
import { writeMissionIcons } from "./android-icons-convert.ts";

const outPath = process.argv[2];
try {
  if (!outPath || process.argv.length > 3) throw new Error("Expected one argument: <out-file>");
  await writeMissionIcons(missionIcons, outPath);
} catch (error) {
  console.error(`The Android icons of projects failed: ${(error as Error).message}`);
  process.exitCode = 1;
}
