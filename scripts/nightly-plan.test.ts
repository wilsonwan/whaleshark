import { expect, test } from "vite-plus/test";
import { planNightly } from "./nightly-plan.ts";
import { GitHubStandIn } from "./nightly-stand-in.ts";

const now = new Date("2026-12-22T12:00:00Z");
const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000);
const [head, older] = ["b".repeat(40), "a".repeat(40)];
const scheduled = {
  NIGHTLY: "on",
  GITHUB_REF: "refs/heads/main",
  GITHUB_EVENT_NAME: "schedule",
  GITHUB_SHA: head,
};
const afterCheck = { ...scheduled, GITHUB_EVENT_NAME: "workflow_run", CHECK_EVENT: "push" };
const manual = { ...scheduled, GITHUB_EVENT_NAME: "workflow_dispatch" };

const workflow = "jobs: { test: { name: Tests } }";
const checkRun = (commit: string, conclusion = "success") => ({
  id: 1,
  commit,
  status: "completed",
  conclusion,
  jobs: [{ name: "Tests", status: "completed", conclusion }],
});

function repository() {
  const github = new GitHubStandIn(
    [
      { oid: head, title: "Newer" },
      { oid: older, title: "Older" },
    ],
    () => now,
  );
  github.runs = [checkRun(head)];
  return github;
}
function withNightly(commit: string, minutes: number) {
  const github = repository();
  github.publish("v0.0.1-nightly.20261222.1", commit, ago(minutes));
  github.point("0.0.1-nightly.20261222.1");
  return github;
}
const plan = (github: GitHubStandIn, env: NodeJS.ProcessEnv = scheduled) =>
  planNightly(env, "0.0.1", now, github.run, workflow);

test("the first run builds the first nightly of the date", () => {
  for (const env of [afterCheck, scheduled, manual])
    expect(plan(repository(), env)).toEqual({ version: "0.0.1-nightly.20261222.1" });
});

test("nothing is asked of GitHub while nightlies are off or the run is not for main", () => {
  for (const NIGHTLY of [undefined, "", "off", "ON", "true"]) {
    const github = repository();
    expect(plan(github, { ...manual, NIGHTLY })).toEqual({
      skip: expect.stringContaining("`NIGHTLY`"),
    });
    expect(github.calls).toEqual([]);
  }
  for (const GITHUB_REF of ["refs/heads/other", "refs/tags/main", undefined]) {
    const github = repository();
    expect(plan(github, { ...manual, GITHUB_REF })).toEqual({
      skip: expect.stringContaining("only `main` is built"),
    });
    expect(github.calls).toEqual([]);
  }
  expect(() => plan(repository(), { ...manual, GITHUB_EVENT_NAME: "push" })).toThrow("manual run");
});

test("the end of a check run that was not for a push builds nothing, and GitHub is not asked", () => {
  for (const CHECK_EVENT of ["pull_request", "", undefined]) {
    const github = repository();
    expect(plan(github, { ...afterCheck, CHECK_EVENT })).toEqual({
      skip: "the `check` run that started this run was not for a push to `main`",
    });
    expect(github.calls).toEqual([]);
  }
});

test("a run whose commit is no longer the head of main builds nothing", () => {
  const github = repository();
  const moved = planNightly(
    { ...manual, GITHUB_SHA: older },
    "0.0.1",
    now,
    (command, args, options) =>
      command === "git" && args[1] === "HEAD"
        ? { status: 0, stdout: Buffer.from(older), stderr: Buffer.alloc(0) }
        : github.run(command, args, options),
  );
  expect(moved).toEqual({ skip: expect.stringContaining("moved on") });
  expect(() => plan(repository(), { ...manual, GITHUB_SHA: older })).toThrow("checkout");
});

test("the commit of the newest nightly is not built again, whoever asks", () => {
  for (const env of [afterCheck, scheduled, manual])
    expect(plan(withNightly(head, 600), env)).toEqual({
      skip: expect.stringContaining("already is this commit"),
    });
});

test("every run but a manual one waits for three hours after the newest nightly", () => {
  const next = { version: "0.0.1-nightly.20261222.2" };
  for (const env of [afterCheck, scheduled]) {
    expect(plan(withNightly(older, 179), env)).toEqual({
      skip: expect.stringContaining("less than 3 hours ago"),
    });
    expect(plan(withNightly(older, 180), env)).toEqual(next);
  }
  expect(plan(withNightly(older, 1), manual)).toEqual(next);
});

test("a commit whose checks did not pass is not built, and the reason names the job", () => {
  const github = repository();
  github.runs = [checkRun(head, "failure")];
  for (const env of [afterCheck, scheduled, manual])
    expect(plan(github, env)).toEqual({
      skip: "the job `Tests` of `check` did not pass on bbbbbbbb (`failure`), and has not passed on `main` since",
    });
});

test("a nightly that no pointer names does not stop the next run", () => {
  const github = withNightly(older, 600);
  github.publish("v0.0.1-nightly.20261222.2", head, ago(5));
  expect(plan(github)).toEqual({ version: "0.0.1-nightly.20261222.3" });
});

test("the version of a deleted nightly is not used again", () => {
  const github = repository();
  github.publish("v0.0.1-nightly.20261222.1", older, ago(600));
  github.point("0.0.1-nightly.20261222.4");
  expect(plan(github)).toEqual({ version: "0.0.1-nightly.20261222.5" });
});

test("a call to GitHub that fails stops the run instead of building", () => {
  const github = withNightly(older, 600);
  for (const word of [
    "list",
    "view",
    "releases/",
    "check.yml",
    "rev-list",
    "actions/runs/1/jobs",
  ]) {
    github.outcome = (args) => (args.some((arg) => arg.includes(word)) ? "refused" : undefined);
    expect(() => plan(github), word).toThrow(/^(?:gh|git) failed/);
  }
});
