import { useEffect, useRef, useState } from "react";
import type { SessionSource } from "../sessions/data";
import type { Project } from "../sessions/model";
import { readProjectPage } from "./all-reads";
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
      .then((result) =>
        result.ok && result.value.state === "signed-in" ? result.value.login : null,
      );
    logins.set(project.machine, login);
  }
  return login;
}

export const itemKey = (project: string, row: Row) => project + "#" + row.number;

/** Who the open pull requests wait for, read only when the list shows everything. */
export function usePeople(source: SessionSource, projects: readonly Project[], wanted: boolean) {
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
      const me = new Map<string, string>();
      for (const { p, page, login } of answers) {
        if (page.ok) for (const row of page.value.items) needs.add(itemKey(p.id, row as Row));
        if (login) me.set(p.machine, login);
      }
      setPeople({ needs, me });
    });
    return () => {
      alive = false;
    };
  }, [source, ids, wanted]);
  return people;
}

export interface Grouped<T> {
  title: string;
  items: T[];
}

export const isAsked = (people: People, project: string, row: Row) =>
  people.needs.has(itemKey(project, row));

export function groupRows<T extends { row: Row; project: Project }>(
  items: T[],
  tab: Tab,
  show: Show | undefined,
  people: People,
): Grouped<T>[] {
  if (tab === "runs") return [{ title: "Runs", items }];
  if (show === "needs-review") return [{ title: "Needs your review", items }];
  if (show === "mine") return [{ title: "Yours", items }];
  if (show === "assigned") return [{ title: "Assigned to you", items }];
  if (tab !== "pullRequests" || show !== "everything")
    return [{ title: tab === "issues" ? "Issues" : "Pull requests", items }];
  const needs: T[] = [];
  const mine: T[] = [];
  const others: T[] = [];
  for (const item of items) {
    const me = people.me.get(item.project.machine);
    if (isAsked(people, item.project.id, item.row)) needs.push(item);
    else if (me && "author" in item.row && item.row.author?.login === me) mine.push(item);
    else others.push(item);
  }
  return [
    { title: "Needs your review", items: needs },
    { title: "Yours", items: mine },
    { title: needs.length || mine.length ? "Other open" : "Pull requests", items: others },
  ].filter((group) => group.items.length > 0);
}
