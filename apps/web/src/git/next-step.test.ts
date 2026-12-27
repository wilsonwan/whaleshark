import { expect, test } from "vite-plus/test";
import { sampleLink } from "./mock-pull-requests";
import { createRepository, statusOf, type MockRepositoryInit } from "./mock-repository";
import { nextStep, offersPublish, onMainBranch } from "./next-step";
import { publishPlan, type PullRequestState } from "./publish";
import type { PullRequestReading } from "./source";

const changed = [{ path: "a.txt", worktree: "new\n" }];
const upstream = (ahead: number, behind = 0) => ({ name: "origin/discount", ahead, behind });

const repositoryOf = (init: MockRepositoryInit) =>
  statusOf(createRepository({ branch: "discount", ...init })).repository!;

const stateOf = (reading: Partial<PullRequestReading> = {}): PullRequestState => ({
  reading: {
    pullRequest: null,
    linkedRepository: null,
    branch: "discount",
    repository: { forge: "github", owner: "sample", name: "shop" },
    suggestedBase: "main",
    upstream: true,
    ...reading,
  },
  account: { state: "signed-in", login: "sample" },
  readError: null,
});

const stepOf = (init: MockRepositoryInit, state = stateOf(), differs: boolean | null = true) =>
  nextStep(repositoryOf(init), state, differs);

test("the step follows the work: commit and push, push what is left, open a PR, then nothing", () => {
  expect(stepOf({ files: changed, upstream: upstream(0) })).toBe("commit-and-push");
  expect(stepOf({ upstream: upstream(1) })).toBe("push");
  expect(stepOf({ upstream: upstream(0) })).toBe("publish");
  const open = stateOf({ pullRequest: { ...sampleLink(7, "1"), head: "discount" } });
  expect(stepOf({ upstream: upstream(0) }, open)).toBeNull();
  expect(stepOf({ files: changed, upstream: upstream(0) }, open)).toBe("commit-and-push");
});

test("a branch with nothing of its own gets no pull request, and neither does one not compared yet", () => {
  expect(stepOf({ upstream: upstream(0) }, stateOf(), false)).toBeNull();
  expect(stepOf({ upstream: upstream(0) }, stateOf(), null)).toBeNull();
});

test("without a branch or a remote the step is only to commit, and a branch that is behind waits for Pull", () => {
  expect(stepOf({ files: changed, branch: null })).toBe("commit");
  const none = stateOf({ repository: null, suggestedBase: null });
  expect(stepOf({ files: changed, remote: null }, none)).toBe("commit");
  expect(stepOf({ upstream: upstream(1, 2) })).toBeNull();
});

test("the main branch is the suggested base, or has one of the usual names", () => {
  const at = (branch: string | null, suggestedBase: string | null) =>
    onMainBranch({ branch }, { suggestedBase });
  expect(at("develop", "develop")).toBe(true);
  expect(at("main", "develop")).toBe(true);
  expect(at("master", null)).toBe(true);
  expect(at("discount", "main")).toBe(false);
  expect(at(null, null)).toBe(false);
});

test("no pull request is offered from the main branch, nor again from a branch that was merged", () => {
  expect(offersPublish(repositoryOf({ branch: "main" }), stateOf({ branch: "main" }))).toBe(false);
  const merged = { ...sampleLink(7, "1"), state: "merged" as const, head: "discount" };
  expect(offersPublish(repositoryOf({}), stateOf({ pullRequest: merged }))).toBe(false);
});

test.each(["topic", "main"])("pushing %s can leave it ahead of origin/main", (branch) => {
  const repo = repositoryOf({ branch, upstream: { name: "origin/main", ahead: 1 } });
  const pushed = { ...repo, pushAhead: 0 };
  expect(nextStep(pushed, stateOf({ branch }), true)).toBe(branch === "main" ? null : "publish");
  const pending = { ...repo, pushAhead: 1 };
  expect(nextStep(pending, stateOf({ branch }), true)).toBe("push");
});

test("the pull request plan counts only commits missing from the push destination", () => {
  const repo = repositoryOf({ upstream: upstream(3) });
  const pending = { ...repo, pushAhead: 1 };
  expect(publishPlan(pending, "main")).toMatch(/^Pushes 1 commit on discount/);
  const pushed = { ...repo, pushAhead: 0 };
  expect(publishPlan(pushed, "main")).toMatch(/^Opens a pull request/);
});

test("a newer push destination prevents the pull request offer", () => {
  const repo = repositoryOf({ upstream: { name: "origin/main", ahead: 1 } });
  const behind = { ...repo, pushAhead: 0, pushBehind: 1 };
  expect(nextStep(behind, stateOf(), true)).toBeNull();
  expect(offersPublish(behind, stateOf())).toBe(false);
});

test("a diverged push destination stops push suggestions", () => {
  const repo = repositoryOf({ upstream: upstream(2), report: { pushBehind: 1 } });
  const diverged = { ...repo, pushAhead: 1 };
  expect(nextStep(diverged, stateOf(), true)).toBeNull();
  const dirty = repositoryOf({ files: changed, upstream: upstream(2), report: { pushBehind: 1 } });
  expect(nextStep(dirty, stateOf(), true)).toBe("commit");
});
