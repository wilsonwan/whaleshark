import { appendFileSync } from "node:fs";
import { changedPaths } from "./changed-paths.ts";
import { jobsForPaths, mergedJobFlags } from "./change-jobs.ts";

const [before, head] = process.argv.slice(2);
if (!head || !process.env.GITHUB_OUTPUT)
  throw new Error("Expected a head revision and GITHUB_OUTPUT");
const jobs = mergedJobFlags(jobsForPaths(changedPaths(before, head)));
appendFileSync(
  process.env.GITHUB_OUTPUT,
  Object.entries(jobs)
    .map(([key, value]) => `${key}=${value}\n`)
    .join(""),
);
