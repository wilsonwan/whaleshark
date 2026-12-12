import { spawnSync } from "node:child_process";
import { draftRelease } from "./draft-release.ts";

const [, , folder, version] = process.argv;
if (!folder || !version || process.argv.length !== 4)
  throw new Error("Expected folder and version.");
draftRelease(folder, version, spawnSync);
