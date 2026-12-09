import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
const [before, head] = process.argv.slice(2);
const base = /^0+$/.test(before)
  ? execFileSync("git", ["hash-object", "-t", "tree", "/dev/null"], { encoding: "utf8" }).trim()
  : before;
const paths = execFileSync("git", ["diff", "--name-only", "--no-renames", "-z", base, head], {
  encoding: "utf8",
})
  .split("\0")
  .filter(Boolean);
const jobs = { lint: false, test: false, build: false };
for (const path of paths) {
  if (path.endsWith(".md") || path === "LICENSE") continue;
  jobs.lint = true;
  const config =
    !path.startsWith("apps/") || /(?:^|\/)(?:[^/]*config[^/]*|package\.json)$/.test(path);
  jobs.test ||= config || /\.[cm]?tsx?$/.test(path);
  jobs.build ||= config || path.startsWith("apps/");
}
appendFileSync(
  process.env.GITHUB_OUTPUT,
  Object.entries(jobs)
    .map(([key, value]) => `${key}=${value}\n`)
    .join(""),
);
