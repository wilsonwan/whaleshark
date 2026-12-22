import type { Result, SessionPullLink } from "@whaleshark/protocol";
import type { ItemReading, PullRequest } from "./forge.ts";
import {
  inOrder,
  isReady,
  mainPull,
  protocolRepository,
  stacksOf,
  urgencyOf,
  type LinkKey,
  type LinkKind,
} from "./link-state.ts";
import { pullPlace, type LinkStore, type NewIssueLink, type NewPullLink } from "./link-store.ts";
import type { MethodError } from "./method-error.ts";

/** `item` is absent when the search for the branch's pull request failed. */
export interface LinkProblem {
  item?: LinkKey;
  kind?: LinkKind;
  error: MethodError;
}

type Origin = LinkKey & { linkedBy: string; linkedAt: number };

export function newPull(
  { forge, repository, linkedBy, linkedAt }: Origin,
  { pull, details }: Extract<ItemReading, { kind: "pullRequest" }>,
  checkedAt: number,
  clean: (pull: PullRequest) => PullRequest = (pull) => pull,
): NewPullLink {
  return {
    forge,
    repository,
    linkedAt,
    details,
    pullRequest: { ...clean(pull), linkedBy, checkedAt },
  };
}

export function newIssue(
  { forge, repository, linkedBy, linkedAt }: Origin,
  { number, url, title, state }: Extract<ItemReading, { kind: "issue" }>["issue"],
  checkedAt: number,
): NewIssueLink {
  return { forge, repository, number, url, title, state, linkedBy, linkedAt, checkedAt };
}

export function sessionLink(kind: LinkKind, { forge, repository, number }: LinkKey) {
  return { kind, repository: protocolRepository(forge, repository), number };
}

export function linkOf({ repository, number }: Pick<SessionPullLink, "repository" | "number">) {
  return { forge: repository.forge, repository, number };
}

export function problemOf({ item, kind }: LinkProblem, { code, message }: MethodError) {
  return item && kind ? [{ ...sessionLink(kind, item), code, message }] : [];
}

export function listedLinks(
  links: Pick<LinkStore, "pulls" | "issues" | "checkout">,
  session: string,
  watchOf: (link: number) => SessionPullLink["watch"],
): Result<"links.list"> {
  const pulls = links.pulls(session).map(pullPlace);
  const stacks = stacksOf(pulls);
  const main = mainPull(pulls, links.checkout(session));
  const places = new Map(
    stacks.flatMap(({ id, size, layers }) =>
      layers.map(({ pull, position }) => [pull, { id, position, size }] as const),
    ),
  );
  return {
    pulls: inOrder(pulls, stacks).map((pull) => {
      const { forge, repository, number, details, link, linkedAt, linkedBy, checkedAt } = pull;
      const { title, url, state, head, base, checks } = link.pullRequest;
      const { mergeable = "unknown" } = details;
      return {
        repository: protocolRepository(forge, repository),
        number,
        url,
        title,
        state,
        head,
        base,
        urgency: urgencyOf(pull),
        checks: { summary: checks.summary, counts: checks.counts },
        conflict: mergeable === "unknown" ? null : mergeable === "conflicting",
        review: details.review ?? null,
        reviewRequested: details.reviewRequested ?? false,
        ready: isReady(pull),
        stack: places.get(pull) ?? null,
        watch: watchOf(pull.id),
        main: pull === main,
        linkedBy,
        linkedAt,
        checkedAt,
      };
    }),
    issues: links.issues(session).map((issue) => {
      const { forge, repository, number, url, title, state, linkedBy, linkedAt, checkedAt } = issue;
      return {
        repository: protocolRepository(forge, repository),
        number,
        url,
        title,
        state,
        linkedBy,
        linkedAt,
        checkedAt,
      };
    }),
    stacks: stacks.map(({ id, forge, repository, base, size, layers }) => ({
      id,
      repository: protocolRepository(forge, repository),
      base,
      size,
      pulls: layers.map(({ pull }) => pull.number),
    })),
  };
}
