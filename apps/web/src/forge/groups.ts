import {
  CircleCheck,
  CircleDot,
  CirclePlay,
  Eye,
  GitMerge,
  GitPullRequest,
  History,
  UserRound,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { SessionSource, Project } from "../sessions";
import { distinctTotal, readProjectPage, type ListFilter, type Page } from "./all-reads";
import { filterFor } from "./Filters";
import { repositoryKey, rowId, type Fields, type Row, type Tab } from "./navigation";
import type { ReadItem } from "./reads";
import { isDone } from "./row-words";
import { withShow, type Show } from "./show";

export const waitingForMe = filterFor(
  "pullRequests",
  withShow({ state: "open", sort: "updated" }, "needs-review"),
)!;

export interface People {
  /** `project#number` of each open pull request that asks for my review. */
  needs: ReadonlySet<string>;
  /** How many open pull requests ask for my review in all, read or not. */
  needsTotal?: number;
  /** The first of them, whether or not the list has them. */
  asked: readonly Found[];
  /** My GitHub login on each connection. */
  me: ReadonlyMap<string, string>;
  /** Whether everything above was asked for and answered. */
  known: boolean;
}

/** A row that was read beside the list. */
export interface Found {
  row: Row;
  project: Project;
  repository: string;
}
const found = (project: Project, page: Page): Found[] =>
  page.items.map((row) => ({
    row,
    project,
    repository: repositoryKey(page.repository),
  }));
/** One reading of a list. With `refresh` nothing read before is used again. */
export interface Round {
  refresh: boolean;
}
export const firstRound: Round = { refresh: false };

const nobody: People = { needs: new Set(), me: new Map(), asked: [], known: false };
const logins = new Map<string, Promise<string | null>>();

export function forgetLogins() {
  logins.clear();
}

function loginOn(source: SessionSource, project: Project) {
  let login = logins.get(project.machine);
  if (!login) {
    login = source
      .forge(project.id)
      .account({})
      .then((result) => {
        if (result.ok && result.value.state === "signed-in") return result.value.login;
        logins.delete(project.machine);
        return null;
      });
    logins.set(project.machine, login);
  }
  return login;
}

export const itemKey = (project: string, row: Row) => project + "#" + row.number;

/**
  Who I am, and for pull requests which of them wait for me. Read only when the list shows
  everything, and read again when `round` changes. A login is kept only once it is signed in.
*/
export function usePeople(
  source: SessionSource,
  projects: readonly Project[],
  tab: Tab,
  wanted: boolean,
  round = firstRound,
) {
  const [people, setPeople] = useState<People>(nobody);
  const latest = useRef(projects);
  latest.current = projects;
  const ids = projects.map((p) => p.id).join("\n");
  useEffect(() => {
    if (!wanted) return;
    let alive = true;
    const listed = latest.current;
    void Promise.all(
      listed.map(async (p) => {
        const [page, login] = await Promise.all([
          tab === "pullRequests"
            ? readProjectPage(source, p, waitingForMe, {
                wanted: () => alive,
                refresh: round.refresh,
              })
            : undefined,
          loginOn(source, p),
        ]);
        return { p, page, login };
      }),
    ).then((answers) => {
      if (!alive) return;
      const needs = new Set<string>();
      const asked: Found[] = [];
      const needsTotal = distinctTotal(answers.flatMap(({ page }) => page ?? [])) ?? 0;
      const me = new Map<string, string>();
      for (const { p, page, login } of answers) {
        if (page?.ok) {
          asked.push(...found(p, page.value));
          for (const row of page.value.items) needs.add(itemKey(p.id, row));
        }
        if (login) me.set(p.machine, login);
      }
      setPeople({ needs, me, needsTotal, asked, known: true });
    });
    return () => {
      alive = false;
    };
  }, [source, ids, tab, wanted, round]);
  return people;
}

/** What the list of open items leaves out, for a list that nothing narrows. */
export interface Around {
  /** My own that are further down than the page read. */
  mine: readonly Found[];
  mineTotal?: number;
  /** Those merged or closed last, newest first. */
  ended: readonly Found[];
  endedTotal?: number;
  known: boolean;
}
export const nothingAround: Around = { mine: [], ended: [], known: false };
/** How many merged or closed items stand below the open ones. */
export const endedShown = 10;

/** An open list as it was read: how many it has in all, and whether there are more pages. */
export interface OpenList {
  project: Project;
  total: number;
  more: boolean;
}

/**
  Reads what an open list leaves out once `lists` are known, and again when `round` changes. My own
  are asked for only where the open list has more than was read.
*/
export function useAround(
  source: SessionSource,
  lists: readonly OpenList[],
  tab: Tab,
  sort: string | undefined,
  { wanted, round }: { wanted: boolean; round: Round },
): Around {
  const [around, setAround] = useState<Around & { asked?: string }>(nothingAround);
  const latest = useRef(lists);
  latest.current = lists;
  const key = JSON.stringify([
    tab,
    sort,
    lists.map(({ project, total, more }) => [project.machine, project.id, total, more]),
  ]);
  useEffect(() => {
    if (!wanted) return;
    let alive = true;
    const order: Fields = sort ? { sort } : {};
    const all = filterFor(tab, { ...order, state: "all" })!;
    const mine = filterFor(
      tab,
      withShow({ ...order, state: "open" }, tab === "issues" ? "assigned" : "mine"),
    )!;
    const read = (project: Project, filter: ListFilter) =>
      readProjectPage(source, project, filter, {
        wanted: () => alive,
        refresh: round.refresh,
      });
    void Promise.all(
      latest.current.map(async ({ project, total, more }) => {
        const [everything, own] = await Promise.all([
          read(project, all),
          more ? read(project, mine) : undefined,
        ]);
        return { project, total, everything, own };
      }),
    ).then((answers) => {
      if (!alive) return;
      const next = { mine: [] as Found[], ended: [] as Found[] };
      let endedTotal = 0;
      let mineTotal: number | undefined;
      for (const { project, total, everything, own } of answers) {
        if (everything.ok) {
          next.ended.push(...found(project, everything.value).filter(({ row }) => isDone(row)));
          endedTotal += Math.max(0, everything.value.total - total);
        }
        if (own?.ok) {
          next.mine.push(...found(project, own.value));
          mineTotal = (mineTotal ?? 0) + own.value.total;
        }
      }
      setAround({ ...next, endedTotal, mineTotal, known: true, asked: key });
    });
    return () => {
      alive = false;
    };
  }, [source, key, tab, sort, wanted, round]);
  if (!wanted) return nothingAround;
  return around.asked === key ? around : { ...around, known: false };
}

/** The rows with one replaced by what its page read. Whether it is unread stays with the list. */
export function withRead<T extends Row>(rows: readonly T[], { row }: ReadItem): T[] {
  return rows.map((old) =>
    rowId(old) === rowId(row)
      ? ({ ...row, ...("unread" in old && { unread: old.unread }) } as unknown as T)
      : old,
  );
}

const sortKey = (row: Row, sort?: string) =>
  "workflow" in row
    ? row.createdAt
    : sort === "created"
      ? row.createdAt
      : sort === "comments"
        ? row.comments
        : row.updatedAt;
export const inOrder =
  (sort?: string) =>
  (a: Found, b: Found): number =>
    sortKey(b.row, sort) - sortKey(a.row, sort);

/**
  The rows of an open list with those read beside it, each once and in the list's order. What the
  list itself says of a row goes first, and `read` is what an item's own page said last.
*/
export function withAround(
  rows: readonly Found[],
  people: People,
  around: Around,
  sort: string | undefined,
  read?: ReadItem,
): Found[] {
  const kept = new Map<string, Found>();
  for (const each of [...rows, ...people.asked, ...around.mine, ...around.ended]) {
    const name = each.repository + "#" + each.row.number;
    if (kept.has(name)) continue;
    const row = read?.repository === each.repository ? withRead([each.row], read)[0]! : each.row;
    kept.set(name, { ...each, row });
  }
  const all = [...kept.values()].sort(inOrder(sort));
  const done = all.filter(({ row }) => isDone(row));
  return [...all.filter(({ row }) => !isDone(row)), ...done.slice(0, endedShown)];
}

export interface Grouped<T> {
  title: string;
  /** Those merged, closed or over. */
  done?: boolean;
  Icon: LucideIcon;
  items: T[];
  /** The count to show when it differs from the rows read, such as "60+". */
  count?: string;
}

export const isAsked = (people: Pick<People, "needs">, project: string, row: Row) =>
  people.needs.has(itemKey(project, row));

/** Whether the list asks for less than every open pull request, so the count waiting for me does not apply to it. */
export function narrowed(filter: ReturnType<typeof filterFor>) {
  if (!filter) return true;
  return Object.entries(filter.value ?? {}).some(
    ([key, value]) => key !== "sort" && !(key === "state" && value === "open"),
  );
}

const ended = {
  pullRequests: { title: "Merged and closed", Icon: GitMerge },
  issues: { title: "Closed", Icon: CircleCheck },
  runs: { title: "Earlier", Icon: History },
};

function openGroup(tab: Tab, show: Show | undefined) {
  if (tab === "runs") return { title: "Running", Icon: CirclePlay };
  if (show === "needs-review") return { title: "Needs your review", Icon: Eye };
  if (show === "mine") return { title: "Yours", Icon: UserRound };
  if (show === "assigned") return { title: "Assigned to you", Icon: UserRound };
  return tab === "issues"
    ? { title: "Issues", Icon: CircleDot }
    : { title: "PRs", Icon: GitPullRequest };
}

const isMine = (row: Row, me: string | undefined) =>
  me !== undefined &&
  ("stateReason" in row
    ? row.assignees.some(({ login }) => login === me)
    : "author" in row && row.author?.login === me);

/** The open rows, in one group or by whom they wait for, then those that ended. */
export function groupRows<T extends { row: Row; project: Project }>(
  items: T[],
  {
    tab,
    show,
    people,
    total,
    narrow = false,
    around = nothingAround,
  }: {
    tab: Tab;
    show: Show | undefined;
    people: Pick<People, "needs" | "needsTotal" | "me">;
    total?: number;
    narrow?: boolean;
    around?: Pick<Around, "mineTotal" | "endedTotal">;
  },
): Grouped<T>[] {
  const read =
    around.endedTotal === undefined ? items.length : items.filter(({ row }) => !isDone(row)).length;
  const partial = total !== undefined && total > read;
  const some = (list: T[]) => (partial ? list.length + "+" : undefined);
  const done = items.filter(({ row }) => isDone(row));
  const open = done.length ? items.filter(({ row }) => !isDone(row)) : items;
  const whole = (list: T[]) =>
    partial && list.length === items.length ? String(total) : some(list);
  const larger = (count: number | undefined, list: T[]) =>
    count !== undefined && count > list.length ? String(count) : undefined;
  const last = {
    ...ended[tab],
    done: true,
    items: done,
    count: around.endedTotal === undefined ? whole(done) : larger(around.endedTotal, done),
  };
  if (tab === "runs" || show !== "everything")
    return [{ ...openGroup(tab, show), items: open, count: whole(open) }, last].filter(
      (group) => group.items.length > 0,
    );
  const needs: T[] = [];
  const mine: T[] = [];
  const others: T[] = [];
  for (const item of open) {
    if (isAsked(people, item.project.id, item.row)) needs.push(item);
    else if (isMine(item.row, people.me.get(item.project.machine))) mine.push(item);
    else others.push(item);
  }
  return [
    {
      title: "Needs your review",
      Icon: Eye,
      items: needs,
      count: narrow ? some(needs) : larger(people.needsTotal, needs),
    },
    {
      ...openGroup(tab, tab === "issues" ? "assigned" : "mine"),
      items: mine,
      count: around.mineTotal === undefined ? some(mine) : larger(around.mineTotal, mine),
    },
    {
      ...openGroup(tab, show),
      ...((needs.length > 0 || mine.length > 0) && { title: "Other open" }),
      items: others,
      count: some(others),
    },
    last,
  ].filter((group) => group.items.length > 0);
}
