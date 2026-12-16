import { useEffect, useRef, useState } from "react";
import type { SessionSource } from "../sessions/data";
import type { Project } from "../sessions/model";
import { distinctTotal, readProjectPage } from "./all-reads";
import { filterFor } from "./Filters";
import type { Row, Tab } from "./navigation";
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

export function groupRows<T extends { row: Row; project: Project }>(
  items: T[],
  tab: Tab,
  show: Show | undefined,
  people: People,
  total?: number,
  narrow = false,
): Grouped<T>[] {
  const partial = total !== undefined && total > items.length;
  const whole = total === undefined ? undefined : String(total);
  const one = (title: string) => [{ title, items, count: whole }];
  if (tab === "runs") return one("Runs");
  if (show === "needs-review") return one("Needs your review");
  if (show === "mine") return one("Yours");
  if (show === "assigned") return one("Assigned to you");
  if (tab !== "pullRequests" || show !== "everything")
    return one(tab === "issues" ? "Issues" : "Pull requests");
  const needs: T[] = [];
  const mine: T[] = [];
  const others: T[] = [];
  for (const item of items) {
    const me = people.me.get(item.project.machine);
    if (isAsked(people, item.project.id, item.row)) needs.push(item);
    else if (me && "author" in item.row && item.row.author?.login === me) mine.push(item);
    else others.push(item);
  }
  const some = (list: T[]) => (partial ? list.length + "+" : undefined);
  return [
    {
      title: "Needs your review",
      items: needs,
      count: narrow
        ? some(needs)
        : people.needsTotal !== undefined && people.needsTotal > needs.length
          ? String(people.needsTotal)
          : undefined,
    },
    { title: "Yours", items: mine, count: some(mine) },
    {
      title: needs.length || mine.length ? "Other open" : "Pull requests",
      items: others,
      count: some(others),
    },
  ].filter((group) => group.items.length > 0);
}
