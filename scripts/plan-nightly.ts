import { appendFileSync } from "node:fs";
import { planNightly } from "./nightly-plan.ts";
import { repositoryVersion } from "./release-version.ts";

const { GITHUB_OUTPUT, GITHUB_STEP_SUMMARY } = process.env;
if (!GITHUB_OUTPUT || !GITHUB_STEP_SUMMARY)
  throw new Error("Missing GITHUB_OUTPUT or GITHUB_STEP_SUMMARY.");
const plan = planNightly(process.env, repositoryVersion(), new Date());
const line =
  "skip" in plan ? `Nothing was built: ${plan.skip}.` : `Building Whaleshark ${plan.version}.`;
console.log(line);
appendFileSync(GITHUB_STEP_SUMMARY, line + "\n");
appendFileSync(GITHUB_OUTPUT, `version=${"skip" in plan ? "" : plan.version}\n`);
