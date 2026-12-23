import { runCommand, type Runner } from "./release-command.ts";
import { downloads } from "./release-manifest.ts";

// GitHub refuses a release body over 125,000 characters.
const listLimit = 100_000;

interface PullRequest {
  title: string;
  url: string;
  mergeCommit: { oid: string } | null;
}

/** Shows a title as plain text. An `@` is kept from reading as the name of an account. */
function plainText(title: string) {
  return title.replace(/[\\`*_[\]<>&~|]/g, "\\$&").replaceAll("@", "@\u200b");
}

function listPullRequests(pullRequests: readonly PullRequest[]) {
  const lines: string[] = [];
  let length = 0;
  for (const { title, url } of pullRequests) {
    const line = `- [${plainText(title)}](${url})`;
    length += line.length + 1;
    if (length > listLimit) {
      lines.push(`- And ${pullRequests.length - lines.length} more.`);
      break;
    }
    lines.push(line);
  }
  return lines.join("\n");
}

/** The notes of a nightly built at `commit`, whose previous nightly is `previous`. */
export function nightlyNotes(
  version: string,
  previous: string | undefined,
  commit: string,
  run?: Runner,
) {
  const title = `${downloads(version)}An automatic build of \`main\`, version ${version}.\n\n`;
  if (previous === undefined) return `${title}This is the first nightly.\n`;
  const commits = runCommand(
    "git",
    ["rev-list", `refs/tags/v${previous}..${commit}`],
    30000,
    run,
  ).split("\n");
  const json = ["--json", "title,url,mergeCommit"];
  const merged = JSON.parse(
    runCommand(
      "gh",
      ["pr", "list", "--base", "main", "--state", "merged", "--limit", "1000", ...json],
      120000,
      run,
    ),
  ) as PullRequest[];
  const byCommit = new Map(merged.map((pull) => [pull.mergeCommit?.oid, pull]));
  const included = commits.map((oid) => byCommit.get(oid)).filter((pull) => pull !== undefined);
  if (!included.length) return `${title}No pull request was merged since ${previous}.\n`;
  return `${title}Merged since ${previous}:\n\n${listPullRequests(included)}\n`;
}
