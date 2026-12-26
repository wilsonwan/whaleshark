import { type SessionSource, type Project, failed, type Outcome } from "../sessions";
import type { filterFor } from "./Filters";
import { repositoryKey } from "./navigation";
import type { ForgeSource, Reply, Request } from "./source";

export async function readRuns(forge: ForgeSource, params: Request<"runs">) {
  let result = await forge.runs(params);
  if (!params.filter?.pullRequest) return result;
  let unreadable = 0;
  while (result.ok && !result.value.items.length && result.value.next) {
    unreadable += result.value.unreadable;
    result = await forge.runs({ ...params, cursor: result.value.next });
  }
  if (result.ok && unreadable)
    return {
      ...result,
      value: { ...result.value, unreadable: unreadable + result.value.unreadable },
    };
  return result;
}

export type Page = Reply<"issues" | "runs" | "pullRequests">;
export type ListFilter = NonNullable<ReturnType<typeof filterFor>>;

/** At most this many forge lists are read at once, across the Forge page and the sidebar count. */
export const concurrentReads = 4;
/** An answer younger than this is used again instead of being read anew. */
export const reuseAnswersMs = 60_000;
/** After GitHub refuses for its limit, the connection is not asked again for this long. */
export const limitPauseMs = 60_000;

const limitReached =
  "GitHub's rate limit for this sign-in is used up. Nothing more is asked for a minute.";
const answers = new Map<
  string,
  {
    login: Promise<string | null>;
    at: number;
    outcome: Promise<Outcome<Page>>;
    wanted: Set<() => boolean>;
  }
>();
const logins = new Map<
  string,
  { source: SessionSource; refresh: boolean; result: Promise<string | null> }
>();

export function personal(filter: ListFilter) {
  return (
    filter.tab !== "runs" &&
    (filter.value?.author === "@me" ||
      filter.value?.assignee === "@me" ||
      (filter.tab === "pullRequests" && filter.value?.review === "requested-from-me"))
  );
}

export function loginOn(source: SessionSource, project: Project, refresh: boolean) {
  const { machine } = project;
  const pending = logins.get(machine);
  if (pending?.source === source && (!refresh || pending.refresh)) return pending.result;
  const result = source
    .forge(project.id)
    .account(refresh ? { refresh } : {})
    .then((reply) => (reply.ok && reply.value.state === "signed-in" ? reply.value.login : null))
    .finally(() => {
      if (logins.get(machine)?.result === result) logins.delete(machine);
    });
  logins.set(machine, { source, refresh, result });
  return result;
}

const limited = new Map<string, number>();
const waiting: (() => void)[] = [];
let running = 0;

export function forgetForgeAnswers() {
  answers.clear();
  logins.clear();
  limited.clear();
}

async function inTurn<T>(work: () => Promise<T>) {
  if (running >= concurrentReads) await new Promise<void>((resolve) => waiting.push(resolve));
  running++;
  try {
    return await work();
  } finally {
    running--;
    waiting.shift()?.();
  }
}

/**
  One page of a project's list, shared by everything that asks for the same page within a
  minute. Every sharer's `wanted` is asked when the read's turn comes; when none is true, nothing
  is sent and the page is no longer shared.
*/
export async function readProjectPage(
  source: SessionSource,
  project: Project,
  filter: ListFilter,
  {
    account,
    cursor = null,
    refresh = false,
    wanted = () => true,
  }: {
    account?: Promise<string | null>;
    cursor?: string | null;
    refresh?: boolean;
    wanted?: () => boolean;
  } = {},
): Promise<Outcome<Page>> {
  if (Date.now() < (limited.get(project.machine) ?? 0))
    return Promise.resolve(failed(limitReached, "forge_rate_limited"));
  const key = JSON.stringify([project.machine, project.id, filter.tab, filter.value, cursor]);
  const kept = answers.get(key);
  const login = account ?? loginOn(source, project, refresh || (!!kept && personal(filter)));
  if (!refresh && kept && Date.now() - kept.at < reuseAnswersMs) {
    const current = await login;
    if (current && current === (await kept.login)) {
      kept.wanted.add(wanted);
      return kept.outcome;
    }
  }
  const sharers = new Set([wanted]);
  const outcome = inTurn(async (): Promise<Outcome<Page>> => {
    if (![...sharers].some((ask) => ask())) {
      if (answers.get(key)?.wanted === sharers) answers.delete(key);
      return failed("Not read.", "cancelled");
    }
    const forge = source.forge(project.id);
    const params = { limit: 30, ...(cursor && { cursor }), ...(refresh && { refresh: true }) };
    const result =
      filter.tab === "runs"
        ? await readRuns(forge, { ...params, filter: filter.value })
        : filter.tab === "issues"
          ? await forge.issues({ ...params, filter: filter.value })
          : await forge.pullRequests({ ...params, filter: filter.value });
    if (!result.ok && result.failure.code === "forge_rate_limited")
      limited.set(project.machine, Date.now() + limitPauseMs);
    return result;
  });
  answers.set(key, { login, at: Date.now(), outcome, wanted: sharers });
  void outcome.then(() => {
    const entry = answers.get(key);
    if (entry?.outcome === outcome) entry.at = Date.now();
  });
  return outcome;
}

/** The sum of the pages' totals, counting a repository that several projects reach once. Null when no page was read. */
export function distinctTotal(outcomes: readonly Outcome<Page>[]): number | null {
  const totals = new Map<string, number>();
  for (const outcome of outcomes)
    if (outcome.ok) totals.set(repositoryKey(outcome.value.repository), outcome.value.total);
  return totals.size ? [...totals.values()].reduce((a, b) => a + b, 0) : null;
}
