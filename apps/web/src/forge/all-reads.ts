import { useEffectEvent, useLayoutEffect } from "react";
import { createQueue, type Queue } from "../git";
import { type SessionSource, type Project, failed, type Outcome } from "../sessions";
import type { filterFor } from "./Filters";
import { repositoryKey, type ForgeView } from "./navigation";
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

/** At most this many forge lists are read at once per computer, across the Forge page and the sidebar count. */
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
    source: SessionSource;
    page?: Page;
    project: string;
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
const queues = new Map<string, Queue>();

export interface ForgeChange {
  project: string;
  /** The `repositoryKey` of its repository. */
  repository: string;
  /** The `pullKey` of a pull request that other pages should read again. */
  pull?: string;
}
interface Changed {
  /** Those whose lists were read before, and those the change was made through. */
  projects: ReadonlySet<string>;
  repositories: ReadonlySet<string>;
  pulls: ReadonlySet<string>;
  /** The view that made the change and reads itself again. */
  origin?: ForgeView;
}
type Listener = (changed: Changed) => void;
const listeners = new Set<Listener>();

export function useForgeChanges(reload: Listener) {
  const changed = useEffectEvent(reload);
  useLayoutEffect(() => {
    listeners.add(changed);
    return () => {
      listeners.delete(changed);
    };
  }, []);
}

export function forgetForgeAnswers() {
  answers.clear();
  queues.clear();
  logins.clear();
  limited.clear();
}

/** Forgets what was read of the repositories, and has every open list of them read them once more. */
export function invalidateForgeAnswers(changes: readonly ForgeChange[], origin?: ForgeView) {
  const projects = new Set(changes.map(({ project }) => project));
  const repositories = new Set(changes.map(({ repository }) => repository));
  const pulls = new Set(changes.flatMap(({ pull }) => pull ?? []));
  for (const answer of answers.values())
    if (answer.page && repositories.has(repositoryKey(answer.page.repository)))
      projects.add(answer.project);
  for (const [key, answer] of answers)
    if (projects.has(answer.project)) {
      answer.wanted.clear();
      answers.delete(key);
    }
  for (const listener of listeners) listener({ projects, repositories, pulls, origin });
}

function inTurn<T>(machine: string, work: () => Promise<T>) {
  let queue = queues.get(machine);
  if (!queue) {
    queue = createQueue(concurrentReads);
    queues.set(machine, queue);
  }
  return queue.run(work, new AbortController().signal);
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
    previous,
    wanted = () => true,
  }: {
    account?: Promise<string | null>;
    cursor?: string | null;
    refresh?: boolean;
    previous?: (page: Page | undefined) => void;
    wanted?: () => boolean;
  } = {},
): Promise<Outcome<Page>> {
  if (Date.now() < (limited.get(project.machine) ?? 0))
    return Promise.resolve(failed(limitReached, "forge_rate_limited"));
  const key = JSON.stringify([project.machine, project.id, filter.tab, filter.value, cursor]);
  const kept = answers.get(key);
  const login = account ?? loginOn(source, project, refresh || (!!kept && personal(filter)));
  if (!refresh && kept && Date.now() - kept.at < reuseAnswersMs) {
    const preview = filter.tab === "runs" && kept.source === source && kept.page;
    if (preview) previous?.(preview);
    const current = await login;
    if (current && current === (await kept.login) && answers.get(key) === kept) {
      kept.wanted.add(wanted);
      return kept.outcome;
    }
    if (preview) previous?.(undefined);
  }
  const sharers = new Set([wanted]);
  const outcome = inTurn(project.machine, async (): Promise<Outcome<Page>> => {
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
    if (!sharers.size) return failed("Not read.", "cancelled");
    if (!result.ok && result.failure.code === "forge_rate_limited")
      limited.set(project.machine, Date.now() + limitPauseMs);
    return result;
  });
  answers.set(key, {
    source,
    project: project.id,
    login,
    at: Date.now(),
    outcome,
    wanted: sharers,
  });
  void outcome.then((reply) => {
    const entry = answers.get(key);
    if (entry?.outcome === outcome) {
      entry.at = Date.now();
      if (reply.ok) entry.page = reply.value;
    }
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
