import { appendFileSync } from "node:fs";
import { publishNightly } from "./nightly-publish.ts";

const [, , folder, version] = process.argv;
if (!folder || !version || process.argv.length !== 4)
  throw new Error("Expected folder and version.");
const { GITHUB_SHA, GITHUB_STEP_SUMMARY } = process.env;
if (!GITHUB_SHA || !GITHUB_STEP_SUMMARY)
  throw new Error("Missing GITHUB_SHA or GITHUB_STEP_SUMMARY.");
publishNightly(folder, version, GITHUB_SHA, (line) => {
  console.log(line);
  if (!line.startsWith("::")) appendFileSync(GITHUB_STEP_SUMMARY, line + "\n\n");
});
