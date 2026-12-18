import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { replaceView, showView } from "../history/history";
import { useSource } from "../sessions/data";
import type { Project } from "../sessions/model";
import type { Failure } from "../sessions/project-actions";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { Revealed } from "../ui/Revealed";
import { filterFor } from "./Filters";
import { Empty, ListBar, readingText, searchText, ShowSelect } from "./ListParts";
import { RowList } from "./ListRow";
import { forgetLogins, groupRows, isAsked, narrowed, usePeople } from "./groups";
import {
  listView,
  registerActions,
  repositoryKey,
  rowId,
  type Fields,
  type ForgeView,
  type Row,
  type Tab,
} from "./navigation";
import { outsideGitHub, Problem } from "./Problem";
import { defaultFields, showOf } from "./show";
import { forgetForgeAnswers, readProjectPage, type Page } from "./all-reads";

type Result =
  | { state: "reading" }
  | { state: "read"; page: Page; rows: Row[] }
  | { state: "failed"; failure: Failure };

const filters: Partial<Record<Tab, Fields>> = {};

export function forgetAllProjectsAnswers() {
  forgetForgeAnswers();
  forgetLogins();
  for (const tab of Object.keys(filters) as Tab[]) delete filters[tab];
}

const sortKey = (row: Row, sort?: string) =>
  "workflow" in row
    ? row.createdAt
    : sort === "created"
      ? row.createdAt
      : sort === "comments"
        ? row.comments
        : row.updatedAt;

export function AllList({ view, projects }: { view: ForgeView; projects: Project[] }) {
  const source = useSource();
  const { tab } = view;
  const [fields, setFields] = useState<Fields>(() => filters[tab] ?? defaultFields(tab));
  const [results, setResults] = useState<Record<string, Result>>({});
  const [loaded, setLoaded] = useState<Fields>();
  const [filtering, setFiltering] = useState(false);
  const [round, setRound] = useState(0);
  const serial = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const search = useRef<HTMLInputElement>(null);
  const valid = filterFor(tab, fields);
  const show = tab === "runs" ? undefined : showOf(fields);
  const people = usePeople(
    source,
    projects,
    tab === "pullRequests" && show === "everything",
    round,
  );

  function load(values: Fields, refresh = false, more?: Record<string, Result>) {
    clearTimeout(timer.current);
    const id = ++serial.current;
    const filter = filterFor(tab, values);
    if (!filter) return;
    setLoaded(values);
    const targets = projects.filter((p) => {
      if (!more) return true;
      const result = more[p.id];
      return result?.state === "read" && result.page.next;
    });
    setResults((previous) => {
      const next: Record<string, Result> = more ? { ...previous } : {};
      for (const p of targets) next[p.id] = { state: "reading" };
      return next;
    });
    for (const p of targets) {
      const earlier = more?.[p.id];
      const cursor = earlier?.state === "read" ? earlier.page.next : null;
      void readProjectPage(source, p, filter, {
        cursor,
        refresh,
        wanted: () => serial.current === id,
      }).then((outcome) => {
        if (serial.current !== id) return;
        setResults((previous) => ({
          ...previous,
          [p.id]: outcome.ok
            ? {
                state: "read",
                page: outcome.value,
                rows: [
                  ...(earlier?.state === "read" ? earlier.rows : []),
                  ...(outcome.value.items as Row[]),
                ],
              }
            : { state: "failed", failure: outcome.failure },
        }));
      });
    }
  }

  function change(next: Fields, delay = false) {
    filters[tab] = next;
    setFields(next);
    clearTimeout(timer.current);
    if (delay) timer.current = setTimeout(() => load(next), 400);
    else load(next);
  }
  const refresh = () => {
    setRound((r) => r + 1);
    load(fields, true);
  };

  const loadInitial = useEffectEvent(() => load(fields));
  const stop = useEffectEvent(() => {
    serial.current++;
    clearTimeout(timer.current);
  });
  const listed = projects.map((p) => p.machine + "/" + p.id).join("\n");
  useEffect(() => {
    loadInitial();
    return stop;
  }, [listed]);
  useLayoutEffect(() =>
    registerActions({ refresh, search: tab === "runs" ? undefined : () => search.current }),
  );

  const seen = new Map<string, Project>();
  const rows: { row: Row; project: Project; repository: string }[] = [];
  const outside: Project[] = [];
  const accounts = new Map<string, Failure>();
  const limits = new Map<string, Failure>();
  const failures: { project: Project; failure: Failure }[] = [];
  let reading = 0;
  let more = false;
  let total = 0;
  for (const p of projects) {
    const result = results[p.id];
    if (!result || result.state === "reading") {
      reading++;
      continue;
    }
    if (result.state === "failed") {
      const { code } = result.failure;
      if (code && outsideGitHub.has(code)) outside.push(p);
      else if (code === "forge_signed_out" || code === "forge_unavailable") {
        if (!accounts.has(p.machine)) accounts.set(p.machine, result.failure);
      } else if (code === "forge_rate_limited") {
        if (!limits.has(p.machine)) limits.set(p.machine, result.failure);
      } else failures.push({ project: p, failure: result.failure });
      continue;
    }
    const repository = repositoryKey(result.page.repository);
    if (seen.has(repository)) continue;
    seen.set(repository, p);
    if (result.page.next) more = true;
    total += result.page.total;
    for (const row of result.rows) rows.push({ row, project: p, repository });
  }
  rows.sort((a, b) => sortKey(b.row, fields.sort) - sortKey(a.row, fields.sort));

  const settled = reading === 0 && Object.keys(results).length > 0;
  const only = seen.size === 1 ? [...seen.values()][0] : undefined;
  useLayoutEffect(() => {
    if (view.all === "default" && settled && only && !failures.length && !accounts.size)
      replaceView(listView(only, tab));
  });

  return (
    <>
      <ListBar
        tab={tab}
        onTab={(next) => showView({ ...view, tab: next })}
        search={
          tab !== "runs" && (
            <Input
              ref={search}
              className="pl-7"
              aria-label="Search"
              placeholder="Search"
              value={fields.query ?? ""}
              onChange={(e) =>
                change({ ...fields, query: searchText(e.currentTarget.value) }, true)
              }
            />
          )
        }
        filter={{ open: filtering, toggle: () => setFiltering(!filtering) }}
        refresh={{ run: refresh, disabled: !valid }}
      />
      {filtering && tab !== "runs" && (
        <div className="grid w-full grid-cols-[repeat(auto-fit,minmax(9rem,1fr))] gap-2 text-small">
          <div className="flex min-w-0 flex-col gap-1">
            Show
            <ShowSelect tab={tab} fields={fields} change={change} />
          </div>
        </div>
      )}
      {[...accounts].map(([machine, failure]) => (
        <Problem
          key={machine}
          machine={machine}
          code={failure.code}
          message={failure.message}
          retry={refresh}
        />
      ))}
      {[...limits].map(([machine, failure]) => (
        <p key={machine} role="alert">
          <Revealed controls text={failure.message} />
        </p>
      ))}
      <RowList
        tab={tab}
        count={rows.length}
        groups={groupRows(
          rows.map(({ row, project, repository }) => ({
            key: project.id + "/" + rowId(row),
            id: rowId(row),
            row,
            project,
            asked: show === "needs-review" || isAsked(people, project.id, row),
            open: () => showView({ ...listView(project, tab), item: rowId(row), repository }),
          })),
          tab,
          show,
          people,
          settled ? total : undefined,
          narrowed(valid),
        )}
      />
      {reading > 0 && rows.length === 0 && <p role="status">{readingText(tab)}</p>}
      {settled && rows.length === 0 && !accounts.size && seen.size > 0 && (
        <Empty tab={tab} fields={fields} change={change} />
      )}
      {failures.map(({ project, failure }) => (
        <p key={project.id} className="text-small text-muted">
          <Revealed controls text={project.name + ": " + failure.message} />
        </p>
      ))}
      {outside.length > 0 && (
        <p className="text-small text-muted">
          <Revealed
            controls
            text={"Not on GitHub, so left out: " + outside.map((p) => p.name).join(", ") + "."}
          />
        </p>
      )}
      {settled && more && loaded === fields && (
        <Button onClick={() => load(fields, false, results)}>Load more</Button>
      )}
    </>
  );
}
