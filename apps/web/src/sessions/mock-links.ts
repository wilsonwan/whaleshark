import {
  errorCode,
  maxSessionLinks,
  type Params,
  type PullRequestWatch,
  type Result,
  type SessionLinks,
  type SessionPullLink,
} from "@whaleshark/protocol";
import type { LinkMethod, SessionSource } from "./data";
import type { Session } from "./model";
import { failed, ok, type Outcome } from "./project-actions";

type Issue = SessionLinks["issues"][number];
type Item = SessionPullLink | Issue;
type Kind = Params<"links.remove">["kind"];

const urgencies = ["failed", "attention", "running", "open", "done"];

function same(a: Pick<Item, "repository" | "number">) {
  const key = ({ repository: { owner, name }, number }: typeof a) =>
    `${owner}/${name}#${number}`.toLowerCase();
  return (b: typeof a) => key(a) === key(b);
}

function summaryOf({ number, state, checks, watch }: SessionPullLink): Session["pullRequest"] {
  const { failed, pending } = checks.counts;
  return { number, state, checks: checks.summary, failed, pending, watch };
}

/** The pull requests and issues of the mock's sessions, in the order they were given or added. */
export function mockLinks(
  find: (session: string) => Session | undefined,
  publish: (session: Session) => void,
) {
  const held = new Map<string, SessionLinks>();
  const removed = new Map<string, { kind: Kind; item: Item }[]>();

  function set(session: string, links: SessionLinks) {
    const row = find(session);
    if (!row) return;
    const main = links.pulls.find((pull) => pull.main) ?? links.pulls[0];
    const pulls = links.pulls.map((pull) => ({ ...pull, main: pull === main }));
    held.set(session, { ...links, pulls });
    const ranks = pulls.map((pull) => urgencies.indexOf(pull.urgency));
    publish({
      ...row,
      pullRequest: main ? summaryOf(main) : null,
      links: {
        pulls: pulls.length,
        issues: links.issues.length,
        state: ranks.length ? urgencies[Math.min(...ranks)]! : null,
      },
    });
  }

  function addressed(params: Params<"links.add">, links: SessionLinks) {
    if (params.url === undefined)
      return {
        repository: params.repository ??
          links.pulls[0]?.repository ?? {
            forge: "github",
            host: "github.com",
            owner: "sample",
            name: "whaleshark",
          },
        number: params.number!,
        kind: undefined,
      };
    const found = /^https:\/\/([^/]+)\/([^/]+)\/([^/]+)\/(pull|issues)\/(\d+)/.exec(params.url);
    if (!found) return undefined;
    const [, host, owner, name, path, number] = found;
    return {
      repository: { forge: "github", host: host!, owner: owner!, name: name! },
      number: Number(number),
      kind: path === "issues" ? ("issue" as const) : ("pullRequest" as const),
    };
  }

  function add(params: Params<"links.add">, links: SessionLinks): Outcome<Result<"links.add">> {
    const at = addressed(params, links);
    if (!at) return failed("This is not the address of a pull request or an issue.");
    const { session } = params;
    const before = removed.get(session)?.find(({ item }) => same(at)(item));
    const kind = at.kind ?? before?.kind ?? "pullRequest";
    const added = { kind, repository: at.repository, number: at.number };
    const list: readonly Item[] = kind === "issue" ? links.issues : links.pulls;
    if (!list.some(same(at))) {
      if (list.length >= maxSessionLinks)
        return failed("This session is full.", errorCode.limitReached);
      const now = Date.now();
      const { repository, number } = at;
      const fields = {
        repository,
        number,
        linkedBy: "person",
        linkedAt: now,
        checkedAt: now,
        url: `https://github.com/${repository.owner}/${repository.name}/${kind === "issue" ? "issues" : "pull"}/${number}`,
      };
      set(
        session,
        kind === "issue"
          ? {
              ...links,
              issues: [
                ...links.issues,
                { title: `Issue ${number}`, state: "open", ...before?.item, ...fields } as Issue,
              ],
            }
          : {
              ...links,
              pulls: [
                ...links.pulls,
                {
                  title: `Pull request ${number}`,
                  state: "open",
                  head: `branch-${number}`,
                  base: "main",
                  urgency: "open",
                  checks: {
                    summary: "none",
                    counts: { passed: 0, failed: 0, pending: 0, skipped: 0 },
                  },
                  conflict: null,
                  review: null,
                  reviewRequested: false,
                  ready: false,
                  stack: null,
                  main: false,
                  ...before?.item,
                  ...fields,
                  watch: null,
                } as SessionPullLink,
              ],
            },
      );
    }
    return ok({ added, links: held.get(session)! });
  }

  function remove({ session, kind, repository, number }: Params<"links.remove">) {
    const links = held.get(session)!;
    const matches = same({ repository, number });
    const list: readonly Item[] = kind === "issue" ? links.issues : links.pulls;
    const item = list.find(matches);
    if (item) removed.set(session, [{ kind, item }, ...(removed.get(session) ?? [])]);
    set(
      session,
      kind === "issue"
        ? { ...links, issues: links.issues.filter((issue) => !matches(issue)) }
        : { ...links, pulls: links.pulls.filter((pull) => !matches(pull)) },
    );
    return ok({ links: held.get(session)! });
  }

  function answer(method: LinkMethod, params: Params<LinkMethod>): Outcome<Result<LinkMethod>> {
    const links = held.get(params.session);
    if (!links) return failed("Session not found.", errorCode.notFound);
    switch (method) {
      case "links.list":
        return ok(links);
      case "links.refresh":
        return ok({ ...links, problems: [] });
      case "links.get": {
        const link = links.pulls.find(same(params as Params<"links.get">));
        if (!link)
          return failed("This pull request is not linked to the session.", errorCode.notFound);
        return ok({
          link,
          pullRequest: {
            ...link,
            headCommit: "c".repeat(40),
            checks: { ...link.checks, items: [], truncated: false },
          },
        });
      }
      case "links.add":
        return add(params as Params<"links.add">, links);
      case "links.remove":
        return remove(params as Params<"links.remove">);
    }
  }

  return {
    links: (async (method, params) => answer(method, params)) as SessionSource["links"],
    setLinks: set,
    read: (session: string) => held.get(session),
    receive: (session: string, links: SessionLinks) => held.set(session, links),
    holds: ({ session, repository, number }: Params<"pullRequests.watch">) =>
      held.get(session)?.pulls.find(same({ repository: { ...repository, host: "" }, number })),
    setWatch(
      { session, repository, number }: Params<"pullRequests.watch">,
      watch: PullRequestWatch | null,
    ) {
      const links = held.get(session)!;
      const matches = same({ repository: { ...repository, host: "" }, number });
      const pulls = links.pulls.map((pull) => (matches(pull) ? { ...pull, watch } : pull));
      set(session, { ...links, pulls });
    },
  };
}
