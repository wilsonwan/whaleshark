import {
  gitCommitParamsSchema,
  pullRequestBranchSchema,
  pullRequestMethods,
} from "@whaleshark/protocol";
import {
  nothingToCommit,
  commitCount,
  pushAvailability,
  type Availability,
  type Moment,
} from "./model";
import { plainText } from "./paths";
import type { Account, GitRepository, PublishFields, PullRequestReading } from "./source";

export interface PublishDraft {
  title: string;
  body: string;
  base: string;
  draft: boolean;
  message: string;
}

export interface PullRequestState {
  reading: PullRequestReading | null;
  account: Account | null;
  readError: string | null;
}

export const initialDraft = (reading: PullRequestReading): PublishDraft => ({
  title: "",
  body: "",
  base: reading.suggestedBase ?? "",
  draft: false,
  message: "",
});

export const validBase = (base: string) => !base || pullRequestBranchSchema.safeParse(base).success;

export function publishFields(repo: GitRepository, form: PublishDraft): PublishFields {
  const { title, body, base, draft, message } = form;
  return {
    title,
    body,
    draft,
    ...(base ? { base } : {}),
    ...(nothingToCommit(repo) ? {} : { commit: { message, all: repo.counts.staged === 0 } }),
  };
}

export function publishPlan(repo: GitRepository, base: string) {
  const branch = plainText(repo.branch ?? "HEAD");
  const into = base ? plainText(base) : "the repository's default branch";
  const end = `and opens a pull request into ${into}.`;
  if (nothingToCommit(repo)) {
    const ahead = repo.upstream?.gone ? undefined : repo.upstream?.ahead;
    if (ahead === 0) return `Opens a pull request from ${branch} into ${into}.`;
    return ahead == null
      ? `Pushes ${branch} ${end}`
      : `Pushes ${ahead} ${ahead === 1 ? "commit" : "commits"} on ${branch} ${end}`;
  }
  const staged = repo.counts.staged > 0;
  const count = commitCount(repo);
  return `Commits ${staged || count === "1" ? "the" : "all"} ${count} ${staged ? "staged" : "changed"} ${count === "1" ? "file" : "files"}, pushes ${branch} ${end}`;
}

export function offerPublish({ reading, account }: PullRequestState) {
  if (!reading?.repository || account?.state !== "signed-in") return false;
  const { pullRequest: link, branch, several, suggestedBase } = reading;
  if (link?.state !== "open" && link?.state !== "draft") return true;
  return !!several && branch !== null && branch !== link.head && branch !== suggestedBase;
}

export function publishAvailability(
  repo: GitRepository,
  moment: Moment,
  state: PullRequestState,
  form?: PublishDraft,
): Availability {
  const refuse = (reason: string) => ({ enabled: false as const, reason });
  const canPush = pushAvailability(repo, moment);
  if (!canPush.enabled) return canPush;
  if (repo.counts.conflicted) return refuse("Resolve the conflicts first");
  const { reading, account } = state;
  if (!reading?.repository) return refuse("A GitHub remote is required");
  if (!reading.branch) return refuse("HEAD is detached");
  if (account?.state !== "signed-in") return refuse("Sign in to GitHub first");
  const link = reading.pullRequest;
  if (link?.state === "merged" && repo.branch === link.head)
    return refuse("This branch's pull request is merged. Start the next change on a new branch.");
  if (!form) return { enabled: true };
  const { title, body, base, message } = form;
  if (!title.trim()) return refuse("Write a title");
  if (!pullRequestMethods["pullRequests.publish"].params.shape.title.safeParse(title).success)
    return refuse("Use one line of up to 256 characters for the title");
  if (!pullRequestMethods["pullRequests.publish"].params.shape.body.safeParse(body).success)
    return refuse("Use up to 65,536 characters for the description");
  if (!validBase(base)) return refuse("Use a valid branch name of up to 255 bytes");
  if (!nothingToCommit(repo)) {
    if (!message.trim()) return refuse("Write a commit message");
    if (!gitCommitParamsSchema.shape.message.safeParse(message).success)
      return refuse("Use up to 20,000 characters for the commit message");
  }
  return { enabled: true };
}

export function githubAddress(url: string | null | undefined) {
  if (
    !url ||
    !/^https:\/\/[^/\\\s]/i.test(url) ||
    /[\s\\\p{Cc}\p{Cf}]/u.test(url) ||
    !URL.canParse(url)
  )
    return null;
  const { username, password } = new URL(url);
  return username || password ? null : url;
}

export function diagnostic(message: string) {
  return Array.from(message)
    .slice(0, 4000)
    .join("")
    .replace(/[^\r\n\t]+/gu, plainText);
}
