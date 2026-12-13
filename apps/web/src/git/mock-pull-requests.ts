import { errorCode, type PullRequestSummary } from "@whaleshark/protocol";
import { failed, ok, type Outcome } from "../sessions/project-actions";
import { commit, push, stage, type MockRepository } from "./mock-repository";
import type { LinkedPullRequest, Published, PublishFields, PullRequestReading } from "./source";

export function reportLink(
  source: Pick<import("../sessions/mock").MockSource, "getState" | "setPullRequest">,
) {
  return (id: string, summary: PullRequestSummary | null) => {
    const previous = source.getState()?.sessions.find((s) => s.id === id)?.pullRequest;
    source.setPullRequest(
      id,
      summary && previous?.number === summary.number
        ? { ...summary, watch: previous.watch }
        : summary,
    );
  };
}

export function summaryOf(link: LinkedPullRequest): PullRequestSummary {
  const {
    number,
    state,
    checks: { summary, counts },
  } = link;
  return {
    number,
    state,
    checks: summary,
    watch: null,
    failed: Math.min(counts.failed, 99_999),
    pending: Math.min(counts.pending, 99_999),
  };
}

export function readingOf(repo: MockRepository): PullRequestReading {
  return {
    pullRequest: repo.pullRequest,
    linkedRepository: repo.pullRequest ? repo.linkedRepository : null,
    branch: repo.branch,
    repository: repo.remote ? repo.destination : null,
    suggestedBase: repo.suggestedBase,
    upstream: repo.upstream !== null && !repo.upstream.gone,
  };
}

export function sampleLink(number: number, headCommit: string): LinkedPullRequest {
  return {
    number,
    state: "open",
    title: "Update the project",
    head: "main",
    base: "develop",
    headCommit,
    url: `https://github.com/sample/whaleshark/pull/${number}`,
    linkedBy: "published",
    checkedAt: Date.now(),
    checks: {
      summary: "none",
      counts: { passed: 0, failed: 0, pending: 0, skipped: 0 },
      items: [],
      truncated: false,
    },
  };
}

export function refreshSample(repo: MockRepository, force: boolean) {
  const link = repo.pullRequest;
  if (!link) return;
  const { checks } = link;
  const finish = force && checks.summary === "pending";
  repo.pullRequest = {
    ...link,
    checkedAt: Date.now(),
    checks: finish
      ? {
          ...checks,
          summary: "passed",
          counts: {
            ...checks.counts,
            passed: checks.counts.passed + checks.counts.pending,
            pending: 0,
          },
          items: checks.items.map((item) =>
            item.state === "pending" ? { ...item, state: "passed" } : item,
          ),
        }
      : checks,
  };
}

export function publishSample(
  repo: MockRepository,
  fields: PublishFields,
  number: number,
): Outcome<Published> {
  const base = fields.base ?? repo.suggestedBase ?? "develop";
  if (base === repo.branch)
    return failed("The base and head branches are the same.", errorCode.sameBranch);
  let id: string | undefined;
  if (fields.commit) {
    if (fields.commit.all) {
      const staged = stage(repo, { all: true });
      if (!staged.ok) return staged;
    }
    const committed = commit(repo, fields.commit.message);
    if (!committed.ok) return committed;
    id = committed.value;
  }
  if (!repo.head) return failed("There is no commit to push.", errorCode.gitFailed);
  const pushed = push(repo);
  if (!pushed.ok)
    return failed(
      (id ? `Committed ${id.slice(0, 7)}. ` : "") + pushed.failure.message,
      pushed.failure.code,
    );
  const previous = repo.pullRequest;
  const existing =
    previous?.head === repo.branch && (previous.state === "open" || previous.state === "draft");
  const headCommit = repo.head;
  if (!existing) repo.linkedRepository = repo.destination;
  repo.pullRequest = existing
    ? { ...previous, headCommit }
    : {
        ...sampleLink(number, headCommit),
        head: pushed.value.branch,
        base,
        title: fields.title.trim(),
        state: fields.draft ? "draft" : "open",
      };
  return ok({
    created: !existing,
    ...(id ? { commit: id } : {}),
    pushed: pushed.value,
    pullRequest: repo.pullRequest,
  });
}
