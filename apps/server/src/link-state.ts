import {
  isReadyToMerge,
  type LinkRepository,
  type SessionSearch,
  type LinksSummary,
  type PullRequestSummary,
} from "@whaleshark/protocol";
import type { ForgeRepository, PullDetails, PullRequest } from "./forge.ts";
import { repositoryKey } from "./repository-key.ts";

export type LinkKind = "pullRequest" | "issue";

export interface LinkKey {
  forge: string;
  repository: ForgeRepository;
  number: number;
}

/** What the session's folder had checked out when the server last read it. */
export interface Checkout {
  branch: string | null;
  forge?: string;
  repository?: ForgeRepository;
}

export interface PullPlace {
  id: number;
  forge: string;
  repository: ForgeRepository;
  linkedAt: number;
  linkedBy: string;
  number: number;
  state: PullRequest["state"];
  checks: PullRequest["checks"]["summary"];
  waiting?: boolean;
  head: string;
  base: string;
  checkedAt: number;
  details: PullDetails;
}

export interface Stack<T> {
  id: string;
  forge: string;
  repository: ForgeRepository;
  base: string;
  size: number;
  /** Bottom first. */
  layers: { pull: T; position: number }[];
}

const urgencies = ["failed", "attention", "running", "open", "done"] as const;
export type Urgency = (typeof urgencies)[number];

export function repositoryId(forge: string, repository: ForgeRepository) {
  return forge + repositoryKey(repository);
}

export function linkId({ forge, repository, number }: LinkKey) {
  return repositoryId(forge, repository) + number;
}

export function protocolRepository(forge: string, repository: ForgeRepository): LinkRepository {
  const { host, owner, name } = repository;
  return { forge, host, owner, name };
}

export function isOpen({ state }: { state: PullRequest["state"] }) {
  return state === "open" || state === "draft";
}

export function isReady({
  state,
  checks,
  details,
}: Pick<PullPlace, "state" | "checks" | "details">) {
  const { mergeable = "unknown", review = null } = details;
  return isReadyToMerge({ state, mergeable, checks, review });
}

function waitsForPerson({ details }: Pick<PullPlace, "details">) {
  return details.review === "changes-requested" || !!details.reviewRequested;
}

export function urgencyOf(
  pull: Pick<PullPlace, "state" | "checks" | "details" | "waiting">,
): Urgency {
  const { checks, details } = pull;
  if (!isOpen(pull)) return "done";
  if (details.mergeable === "conflicting") return "failed";
  if (checks === "failed") return pull.waiting ? "attention" : "failed";
  if ((pull.state === "open" && details.mergeable === "clean") || waitsForPerson(pull))
    return "attention";
  return checks === "pending" ? "running" : "open";
}

/** Whether a pull request is of the checked out branch, and not of a branch with its name elsewhere. */
export function ofBranch(
  pull: Pick<PullPlace, "forge" | "repository" | "head" | "linkedBy" | "details">,
  { branch, forge, repository }: Checkout,
) {
  if (branch === null || pull.head !== branch || pull.details.fromFork) return false;
  if (pull.linkedBy === "branch" || pull.linkedBy === "published") return true;
  return (
    forge !== undefined &&
    repository !== undefined &&
    repositoryId(forge, repository) === repositoryId(pull.forge, pull.repository)
  );
}

function newestFirst(a: PullPlace, b: PullPlace) {
  return b.linkedAt - a.linkedAt || b.id - a.id;
}

export function mainPull<T extends PullPlace>(pulls: readonly T[], checkout: Checkout) {
  const sorted = pulls.toSorted(newestFirst);
  const open = sorted.filter(isOpen);
  return open.find((pull) => ofBranch(pull, checkout)) ?? open[0] ?? sorted[0];
}

function forgeStacks<T extends PullPlace>(pulls: readonly T[]) {
  const readings = new Map<string, T>();
  for (const pull of pulls) {
    if (!pull.details.stack) continue;
    const id = repositoryId(pull.forge, pull.repository) + "#" + pull.details.stack.number;
    const previous = readings.get(id);
    if (!previous || previous.checkedAt < pull.checkedAt) readings.set(id, pull);
  }
  const used = new Set<T>();
  const stacks: Stack<T>[] = [];
  const latest = [...readings].toSorted(([, a], [, b]) => b.checkedAt - a.checkedAt);
  for (const [id, { forge, repository, details }] of latest) {
    const { size, base, entries } = details.stack!;
    const layers = entries.flatMap(({ number }, index) => {
      const pull = pulls.find(
        (pull) =>
          pull.number === number &&
          !used.has(pull) &&
          repositoryId(pull.forge, pull.repository) === repositoryId(forge, repository),
      );
      return pull ? [{ pull, position: index + 1 }] : [];
    });
    if (!layers.length) continue;
    for (const { pull } of layers) used.add(pull);
    stacks.push({
      id,
      forge,
      repository,
      base,
      size: Math.max(size, layers.at(-1)!.position),
      layers,
    });
  }
  return { stacks, used };
}

function preferred(a: PullPlace, b: PullPlace) {
  const rank = ({ state }: PullPlace) => (state === "merged" ? 1 : state === "closed" ? 2 : 0);
  return rank(a) - rank(b) || a.number - b.number;
}

function linkedStacks<T extends PullPlace>(pulls: readonly T[]) {
  const sorted = pulls.toSorted(preferred);
  const branch = (pull: T, name: string) => repositoryId(pull.forge, pull.repository) + name;
  const heads = new Map<string, T>();
  for (const pull of sorted) {
    const key = branch(pull, pull.head);
    if (pull.state !== "closed" && !heads.has(key)) heads.set(key, pull);
  }
  const above = new Map<T, T>();
  const placed = new Set<T>();
  for (const pull of sorted) {
    const below = heads.get(branch(pull, pull.base));
    if (!below || below === pull || above.has(below)) continue;
    above.set(below, pull);
    placed.add(pull);
  }
  const stacks: Stack<T>[] = [];
  for (const bottom of sorted) {
    if (placed.has(bottom) || !above.has(bottom)) continue;
    const layers: Stack<T>["layers"] = [];
    for (let pull: T | undefined = bottom; pull; pull = above.get(pull))
      layers.push({ pull, position: layers.length + 1 });
    const { forge, repository, number, base } = bottom;
    stacks.push({
      id: repositoryId(forge, repository) + "/" + number,
      forge,
      repository,
      base,
      size: layers.length,
      layers,
    });
  }
  return stacks;
}

/** The forge's own stacks, then those the bases and heads of the other pull requests make. */
export function stacksOf<T extends PullPlace>(pulls: readonly T[]): Stack<T>[] {
  const own = pulls.filter((pull) => !pull.details.fromFork);
  const { stacks, used } = forgeStacks(own);
  return [...stacks, ...linkedStacks(own.filter((pull) => !used.has(pull)))];
}

/** Most urgent first, with the layers of one stack together, bottom first. */
export function inOrder<T extends PullPlace>(pulls: readonly T[], stacks: readonly Stack<T>[]) {
  const stacked = new Set(stacks.flatMap(({ layers }) => layers.map(({ pull }) => pull)));
  const groups = [
    ...stacks.map(({ layers }) => layers.map(({ pull }) => pull)),
    ...pulls.filter((pull) => !stacked.has(pull)).map((pull) => [pull]),
  ].map((group) => ({
    group,
    rank: Math.min(...group.map((pull) => urgencies.indexOf(urgencyOf(pull)))),
    newest: group.toSorted(newestFirst)[0]!,
  }));
  return groups
    .toSorted((a, b) => a.rank - b.rank || newestFirst(a.newest, b.newest))
    .flatMap(({ group }) => group);
}

export function linksSummary(
  pulls: readonly PullPlace[],
  issues: number,
): LinksSummary | undefined {
  if (!pulls.length && !issues) return undefined;
  const ranks = pulls.map((pull) => urgencies.indexOf(urgencyOf(pull)));
  const state = ranks.length ? urgencies[Math.min(...ranks)]! : null;
  const ready =
    state !== "failed" &&
    pulls.some(isReady) &&
    !pulls.some((pull) => isOpen(pull) && waitsForPerson(pull));
  return { pulls: pulls.length, issues, state, ...(ready && { ready }) };
}

export type PullSummaries = {
  pullRequest: PullRequestSummary | null;
  links?: LinksSummary;
  search?: SessionSearch;
};
