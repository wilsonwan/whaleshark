import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { replaceView, showView } from "../history/history";
import { useSource } from "../sessions/data";
import type { Project } from "../sessions/model";
import { failed, type Failure, type Outcome } from "../sessions/project-actions";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { Revealed } from "../ui/Revealed";
import { Tabs } from "../ui/Tabs";
import { filterFor } from "./Filters";
import { Empty, readingText, searchText, ShowSelect } from "./ListParts";
import { ListRowContent, listRowName, RowSessions } from "./ListRow";
import {
  listView,
  registerActions,
  repositoryKey,
  rowId,
  tabs,
  type Fields,
  type ForgeView,
  type Row,
  type Tab,
} from "./navigation";
import { outsideGitHub, Problem } from "./Problem";
import { defaultFields } from "./show";
import type { Reply } from "./source";

type Page = Reply<"issues" | "runs" | "pullRequests">;
type Result =
  | { state: "reading" }
  | { state: "read"; page: Page; rows: Row[] }
  | { state: "failed"; failure: Failure };

/** At most this many projects are read at once. */
export const concurrentReads = 4;
/** An answer younger than this is shown again instead of being read anew. */
export const reuseAnswersMs = 60_000;
/** After GitHub refuses for its limit, the connection is not asked again for this long. */
export const limitPauseMs = 60_000;

const limitReached =
  "GitHub's rate limit for this sign-in is used up. Nothing more is asked for a minute.";
const answers = new Map<string, { at: number; outcome: Outcome<Page> }>();
const limited = new Map<string, number>();
const filters: Partial<Record<Tab, Fields>> = {};

export function forgetAllProjectsAnswers() {
  answers.clear();
  limited.clear();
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
  const serial = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const search = useRef<HTMLInputElement>(null);
  const valid = filterFor(tab, fields);

  function load(values: Fields, refresh = false, more?: Record<string, Result>) {
    clearTimeout(timer.current);
    const id = ++serial.current;
    const filter = filterFor(tab, values);
    if (!filter) return;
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
    const queue = [...targets];
    async function readOne(p: Project) {
      const earlier = more?.[p.id];
      const cursor = earlier?.state === "read" ? earlier.page.next : null;
      const key = JSON.stringify([p.machine, p.id, filter!.tab, filter!.value, cursor]);
      const kept = answers.get(key);
      let outcome: Outcome<Page>;
      if (Date.now() < (limited.get(p.machine) ?? 0))
        outcome = failed(limitReached, "forge_rate_limited");
      else if (!refresh && kept && Date.now() - kept.at < reuseAnswersMs) outcome = kept.outcome;
      else {
        const forge = source.forge(p.id);
        const params = {
          limit: 30,
          ...(cursor && { cursor }),
          ...(refresh && { refresh: true }),
        };
        outcome =
          filter!.tab === "runs"
            ? await forge.runs({ ...params, filter: filter!.value })
            : filter!.tab === "issues"
              ? await forge.issues({ ...params, filter: filter!.value })
              : await forge.pullRequests({ ...params, filter: filter!.value });
        answers.set(key, { at: Date.now(), outcome });
        if (!outcome.ok && outcome.failure.code === "forge_rate_limited")
          limited.set(p.machine, Date.now() + limitPauseMs);
      }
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
    }
    async function worker() {
      for (let p = queue.shift(); p && serial.current === id; p = queue.shift()) await readOne(p);
    }
    for (let i = 0; i < concurrentReads; i++) void worker();
  }

  function change(next: Fields, delay = false) {
    filters[tab] = next;
    setFields(next);
    clearTimeout(timer.current);
    if (delay) timer.current = setTimeout(() => load(next), 400);
    else load(next);
  }
  const refresh = () => load(fields, true);

  const loadInitial = useEffectEvent(() => load(fields));
  const stop = useEffectEvent(() => {
    serial.current++;
    clearTimeout(timer.current);
  });
  useEffect(() => {
    loadInitial();
    return stop;
  }, []);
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
      <Tabs
        aria-label="Forge lists"
        value={tab}
        tabs={Object.entries(tabs).map(([value, label]) => ({ value: value as Tab, label }))}
        onValueChange={(next) => showView({ ...view, tab: next })}
      />
      <div className="flex flex-wrap items-center gap-2">
        {tab !== "runs" && (
          <Input
            ref={search}
            className="max-w-80"
            aria-label="Search"
            placeholder="Search"
            value={fields.query ?? ""}
            onChange={(e) =>
              change(
                {
                  ...fields,
                  query: searchText(e.currentTarget.value),
                },
                true,
              )
            }
          />
        )}
        <ShowSelect tab={tab} fields={fields} change={change} />
        <Button disabled={!valid} onClick={refresh}>
          Refresh
        </Button>
      </div>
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
      <ul data-focus="" tabIndex={-1} aria-label={tabs[tab] + " (" + rows.length + ")"}>
        {rows.map(({ row, project, repository }) => (
          <li
            key={project.id + "/" + rowId(row)}
            className="flex items-start gap-1 rounded-lg px-2 py-1.5 hover:bg-hover"
          >
            <button
              type="button"
              data-row={rowId(row)}
              aria-label={listRowName(row, project.name)}
              className="block min-w-0 flex-1 text-left"
              onClick={() => showView({ ...listView(project, tab), item: rowId(row), repository })}
            >
              <ListRowContent row={row} project={project.name} />
            </button>
            {"sessions" in row && <RowSessions ids={row.sessions} />}
          </li>
        ))}
      </ul>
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
      {settled && more && <Button onClick={() => load(fields, false, results)}>Load more</Button>}
    </>
  );
}
