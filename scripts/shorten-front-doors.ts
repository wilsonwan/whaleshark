import { writeFileSync } from "node:fs";
import { compareReaches, findAppReaches, listFile, readListedReaches } from "./front-doors.ts";

const { gone, kept, unlisted } = compareReaches(findAppReaches(), readListedReaches());
writeFileSync(listFile, kept.map((reach) => `${reach}\n`).join(""));
console.log(`Removed ${gone.length}, left ${kept.length}.`);
if (unlisted.length) {
  console.error(`Not in the list, and not added:\n${unlisted.join("\n")}`);
  process.exitCode = 1;
}
