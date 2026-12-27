import { symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { standIn } from "./forge-test-support.ts";
import {
  commitAll,
  git,
  initRepository,
  realGit,
  testGitEnvironment,
  write,
} from "./git-test-support.ts";
import { folder, root } from "./test-session-server.ts";

export const input = { title: "Title for publication", body: "Body of the request\n", draft: true };
export const commit = { all: true, message: "Fix login" };
export const pulls = "repos/acme/widget/pulls";
export const sha = "a".repeat(40);
export const pull = {
  number: 42,
  title: "Old title",
  html_url: "https://github.com/acme/widget/pull/42",
  state: "open",
  draft: false,
  merged_at: null as string | null,
  head: { ref: "topic", sha, repo: { full_name: "acme/widget" } },
  base: { ref: "main" },
};
export const none = { json: { total_count: 0, check_runs: [], statuses: [] } };
export const open = (branch = "topic") =>
  pulls +
  "?head=acme%3A" +
  encodeURIComponent(branch) +
  "&state=open&sort=created&direction=desc&per_page=20";
export const closed = (branch = "topic") =>
  open(branch).replace("state=open&sort=created", "state=closed&sort=updated");

export function prepare(installed = true) {
  const gh = standIn(root, installed);
  const bare = join(root, "bare");
  const transport = join(root, "transport");
  const gitEnv = testGitEnvironment(
    root,
    `[core]\n  sshCommand = ${transport}\n[ssh]\n  variant = simple\n`,
  );
  const env = { ...gitEnv, ...gh.env };
  symlinkSync(realGit(gitEnv), join(env.PATH, "git"));
  writeFileSync(
    transport,
    `#!/bin/sh
case "$2" in
  "git-receive-pack "*) exec git receive-pack '${bare}' ;;
  "git-upload-pack "*) exec git upload-pack '${bare}' ;;
  *) exit 1 ;;
esac
`,
    { mode: 0o755 },
  );
  const run = (...args: string[]) => git(env, folder, ...args).trim();
  const remote = (...args: string[]) => git(env, bare, ...args).trim();
  initRepository(env, folder);
  for (const path of ["a", "b", "c"]) write(folder, path, "first");
  commitAll(env, folder);
  run("init", "--bare", bare);
  run("remote", "add", "origin", "git@github.com:acme/widget.git");
  run("switch", "-c", "topic");
  const answers = {
    user: { json: { login: "ada" } },
    "repos/acme/widget": { json: { default_branch: "main" } },
    [open()]: { json: [] },
    [open() + "&base=main"]: { json: [] },
    [closed()]: { json: [] },
    [pulls]: { json: pull },
    [pulls + "/42"]: { json: pull },
  };
  gh.answer(none, answers);
  return { gh, env, run, bare, remote, answers };
}
