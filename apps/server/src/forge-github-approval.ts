import type { ForgeRunSummary } from "@whaleshark/protocol";
import type { ForgeRequest } from "./forge.ts";
import { record, validName, validOwner } from "./forge-github-fields.ts";
import { count, number, person } from "./forge-github-map.ts";
import { changedFiles, filesEndpoint } from "./forge-github-files.ts";
import type { GhRunner } from "./forge-run.ts";

export function uniqueForkPull(
  runner: GhRunner,
  path: string,
  request: ForgeRequest,
  owner: string,
  branch: string,
  commit: string,
) {
  // GitHub can leave pull_requests empty for a run from a fork.
  const endpoint = path + "/pulls?state=open&head=" + encodeURIComponent(owner + ":" + branch);
  return runner.api(request, "readRun", endpoint, (json) => {
    if (!Array.isArray(json)) return;
    const matches = json.filter((item) => record(record(item).head).sha === commit);
    return matches.length === 1 ? number(record(matches[0]).number) : undefined;
  });
}

export async function approvalTarget(
  runner: GhRunner,
  path: string,
  request: ForgeRequest,
  summary: ForgeRunSummary,
  source: unknown,
) {
  if (summary.result !== "needs-action" || summary.event !== "pull_request" || !source) return;
  const fork = record(source).full_name;
  if (typeof fork !== "string" || ("repos/" + fork).toLowerCase() === path.toLowerCase()) return;
  const [owner, name, extra] = fork.split("/");
  if (!owner || !name || extra !== undefined || !validOwner(owner) || !validName(name)) return;
  let n = summary.pullRequests.at(0);
  if (!n && summary.branch) {
    n = await uniqueForkPull(runner, path, request, owner, summary.branch, summary.headCommit);
  }
  if (!n || summary.pullRequests.length > 1) return;
  const endpoint = path + "/pulls/" + n;
  return runner.api(request, "readRun", endpoint, (json) => {
    const pull = record(json);
    const head = record(pull.head);
    if (
      pull.number !== n ||
      pull.state !== "open" ||
      head.sha !== summary.headCommit ||
      !head.repo ||
      record(head.repo).full_name !== fork
    )
      return;
    return {
      login: person(pull.user).login,
      fork,
      number: n,
      total: count(pull.changed_files),
    };
  });
}

export async function approvalDetails(
  runner: GhRunner,
  path: string,
  request: ForgeRequest,
  summary: ForgeRunSummary,
  source: unknown,
) {
  const target = await approvalTarget(runner, path, request, summary, source);
  if (!target || target.total > 3000) return;
  const { login, fork, number, total } = target;
  const names = new Set<string>();
  const paths = new Set<string>();
  let seen = 0;
  for (let page = 1; seen < total; page++) {
    const changes = await runner.api(
      request,
      "listChangedFiles",
      filesEndpoint(path, number, page),
      (json) => changedFiles(json, page, total),
    );
    if (changes.unreadable || changes.filesCapped) return;
    for (const file of changes.items) {
      if (paths.has(file.path)) return;
      paths.add(file.path);
      for (const name of [file.path, file.oldPath]) {
        if (name?.startsWith(".github/")) names.add(name);
      }
    }
    seen += changes.items.length;
    if (!changes.next && seen !== total) return;
  }
  if (total) {
    const current = await approvalTarget(runner, path, request, summary, source);
    if (current?.number !== number || current.total !== total || current.login !== login) return;
  }
  const files = [...names];
  if (files.length > 3000 || Buffer.byteLength(JSON.stringify(files)) > 1024 * 1024) return;
  return { login, fork, number, files };
}
