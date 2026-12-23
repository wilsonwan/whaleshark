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
import { distinctTotal, readProjectPage } from "./all-reads";
import { filterFor } from "./Filters";
import type { Row, Tab } from "./navigation";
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
  /** My GitHub login on each connection. */
  me: ReadonlyMap<string, string>;
}
const nobody: People = { needs: new Set(), me: new Map() };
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
  Who the open pull requests wait for, read only when the list shows everything, and read again
  when `round` changes. A login is kept only once it is signed in.
*/
export function usePeople(
  source: SessionSource,
  projects: readonly Project[],
  wanted: boolean,
  round = 0,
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
          readProjectPage(source, p, waitingForMe, { wanted: () => alive }),
          loginOn(source, p),
        ]);
        return { p, page, login };
      }),
    ).then((answers) => {
      if (!alive) return;
      const needs = new Set<string>();
      const needsTotal = distinctTotal(answers.map(({ page }) => page)) ?? 0;
      const me = new Map<string, string>();
      for (const { p, page, login } of answers) {
        if (page.ok) for (const row of page.value.items) needs.add(itemKey(p.id, row as Row));
        if (login) me.set(p.machine, login);
      }
      setPeople({ needs, me, needsTotal });
    });
    return () => {
      alive = false;
    };
  }, [source, ids, wanted, round]);
  return people;
}

export interface Grouped<T> {
  title: string;
  Icon: LucideIcon;
  items: T[];
  /** The count to show when it differs from the rows read, such as "60+". */
  count?: string;
}

export const isAsked = (people: People, project: string, row: Row) =>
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

/** The open rows, in one group or by whom they wait for, then those that ended. */
export function groupRows<T extends { row: Row; project: Project }>(
  items: T[],
  tab: Tab,
  show: Show | undefined,
  people: People,
  total?: number,
  narrow = false,
): Grouped<T>[] {
  const partial = total !== undefined && total > items.length;
  const some = (list: T[]) => (partial ? list.length + "+" : undefined);
  const done = items.filter(({ row }) => isDone(row));
  const open = done.length ? items.filter(({ row }) => !isDone(row)) : items;
  const whole = (list: T[]) =>
    partial && list.length === items.length ? String(total) : some(list);
  const last = { ...ended[tab], items: done, count: whole(done) };
  if (tab !== "pullRequests" || show !== "everything")
    return [{ ...openGroup(tab, show), items: open, count: whole(open) }, last].filter(
      (group) => group.items.length > 0,
    );
  const needs: T[] = [];
  const mine: T[] = [];
  const others: T[] = [];
  for (const item of open) {
    const me = people.me.get(item.project.machine);
    if (isAsked(people, item.project.id, item.row)) needs.push(item);
    else if (me && "author" in item.row && item.row.author?.login === me) mine.push(item);
    else others.push(item);
  }
  return [
    {
      title: "Needs your review",
      Icon: Eye,
      items: needs,
      count: narrow
        ? some(needs)
        : people.needsTotal !== undefined && people.needsTotal > needs.length
          ? String(people.needsTotal)
          : undefined,
    },
    { title: "Yours", Icon: UserRound, items: mine, count: some(mine) },
    {
      ...openGroup(tab, show),
      ...((needs.length > 0 || mine.length > 0) && { title: "Other open" }),
      items: others,
      count: some(others),
    },
    last,
  ].filter((group) => group.items.length > 0);
}
