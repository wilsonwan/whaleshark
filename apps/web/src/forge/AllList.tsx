import { useContext, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { replaceView, showView } from "../history/history";
import { useSource, type Project, type Failure } from "../sessions";
import { Button } from "../ui/Button";
import { Revealed } from "../ui/Revealed";
import { filterFor, SharedFilters } from "./Filters";
import { EmptyForge } from "./EmptyForge";
import { Empty, ListFrame, readingText } from "./ListParts";
import { ClosingFoot } from "./ClosingFoot";
import { MoreEnded, RowList, useListed, type OnListed } from "./ListRow";
import { usePicks } from "./picks";
import {
  distinctRows,
  firstRound,
  found,
  groupRows,
  inOrder,
  isAsked,
  narrowed,
  useAround,
  usePeople,
  withAround,
  withRead,
  type Found,
  type OpenList,
} from "./groups";
import {
  listFor,
  listView,
  registerActions,
  repositoryKey,
  rowId,
  type Fields,
  type ForgeView,
  type Row,
  type Tab,
} from "./navigation";
import { ForgeListContext } from "./reads";
import { outsideGitHub, Problem } from "./Problem";
import { defaultFields, showOf } from "./show";
import {
  forgetForgeAnswers,
  useForgeChanges,
  loginOn,
  personal,
  readProjectPage,
  type ListFilter,
  type Page,
} from "./all-reads";
import { UpdateAfter } from "../connection";

type Result =
  | { state: "reading" }
  | {
      state: "read";
      pending?: "checking" | "paging";
      page: Page;
      rows: Row[];
      pages: number;
      account: Promise<string | null>;
    }
  | { state: "failed"; failure: Failure };

type Results = Record<string, Result>;

const filters: Partial<Record<Tab, Fields>> = {};

export function forgetAllProjectsAnswers() {
  forgetForgeAnswers();
  for (const tab of Object.keys(filters) as Tab[]) delete filters[tab];
}

export function AllList({
  view,
  projects,
  preview,
  onListed,
}: {
  view: ForgeView;
  projects: Project[];
  /** The item beside the list that was not opened. */
  preview?: ForgeView;
  onListed: OnListed;
}) {
  const source = useSource();
  const { read, refresh: refreshDetail } = useContext(ForgeListContext)!;
  const { tab } = view;
  const [fields, setFields] = useState<Fields>(() => filters[tab] ?? defaultFields(tab));
  const [answers, setResults] = useState<Results>({});
  const [held, setHeld] = useState<Results>();
  const results = held ?? answers;
  const list = useRef<HTMLUListElement>(null);
  useLayoutEffect(() => {
    const element = list.current;
    if (!element || tab !== "runs") return;
    const hold = () => setHeld(answers);
    const release = () => setHeld(undefined);
    element.addEventListener("pointerdown", hold);
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);
    window.addEventListener("blur", release);
    return () => {
      element.removeEventListener("pointerdown", hold);
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", release);
      window.removeEventListener("blur", release);
    };
  }, [answers, tab]);
  const [loaded, setLoaded] = useState<Fields>();
  const [round, setRound] = useState(firstRound);
  const serial = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const search = useRef<HTMLInputElement>(null);
  const valid = filterFor(tab, fields);
  const show = tab === "runs" ? undefined : showOf(fields);
  const people = usePeople(
    source,
    projects,
    tab,
    show === "everything" &&
      (tab === "pullRequests" || Object.values(results).some(({ state }) => state === "read")),
    round,
  );

  /** With `quiet` the rows stay until they are read again, and several pages stay together for the same login. */
  function load(
    values: Fields,
    { refresh = false, more, quiet }: { refresh?: boolean; more?: Results; quiet?: Results } = {},
  ) {
    clearTimeout(timer.current);
    const id = more && tab === "runs" ? serial.current : ++serial.current;
    const filter = filterFor(tab, values);
    if (!filter) return;
    setLoaded(values);
    const targets = projects.filter((p) => {
      if (quiet && refresh) {
        const kept = quiet[p.id];
        return !kept || kept.state === "reading" || (kept.state === "read" && !!kept.pending);
      }
      if (!more) return true;
      const result = more[p.id];
      return result?.state === "read" && !result.pending && result.page.next;
    });
    if (!quiet)
      setResults((previous) => {
        const next: Results = more ? { ...previous } : {};
        for (const p of targets) {
          const prior = more?.[p.id];
          next[p.id] =
            prior?.state === "read" ? { ...prior, pending: "paging" } : { state: "reading" };
        }
        return next;
      });
    async function loadProject(p: Project, filter: ListFilter) {
      const account = loginOn(source, p, refresh || personal(filter));
      const login = tab === "runs" && !more && !quiet ? null : await account;
      if (serial.current !== id) return;
      const kept = quiet?.[p.id];
      if (
        kept?.state === "read" &&
        !kept.pending &&
        kept.pages > 1 &&
        login &&
        (await kept.account) === login
      )
        return;
      const previous = kept?.state === "read" && kept.pending === "paging" ? kept : more?.[p.id];
      const earlier =
        previous?.state === "read" && login && (await previous.account) === login
          ? previous
          : undefined;
      function publish(result: Result) {
        if (serial.current === id) setResults((results) => ({ ...results, [p.id]: result }));
      }
      function readPage(page: Page, pending?: "checking"): Result {
        return {
          state: "read",
          account,
          page: { ...page, unreadable: (earlier?.page.unreadable ?? 0) + page.unreadable },
          pending,
          pages: (earlier?.pages ?? 0) + 1,
          rows: [...(earlier?.rows ?? []), ...(page.items as Row[])],
        };
      }
      const outcome = await readProjectPage(source, p, filter, {
        account,
        cursor: earlier?.page.next,
        refresh: refresh && !earlier,
        previous:
          more || quiet
            ? undefined
            : (page) => publish(page ? readPage(page, "checking") : { state: "reading" }),
        wanted: () => serial.current === id,
      });
      publish(outcome.ok ? readPage(outcome.value) : { state: "failed", failure: outcome.failure });
    }
    for (const p of targets) void loadProject(p, filter);
  }

  function change(next: Fields, delay = false) {
    filters[tab] = next;
    setFields(next);
    clearTimeout(timer.current);
    if (delay) timer.current = setTimeout(() => load(next), 400);
    else load(next);
  }
  const refresh = () => {
    refreshDetail();
    setRound({ refresh: true });
    load(fields, { refresh: true });
  };
  useForgeChanges(({ projects: changed }) => {
    setRound({ refresh: false, changed });
    if (loaded !== fields) return load(fields);
    const quiet = { ...results };
    for (const id of changed) if (quiet[id]) quiet[id] = { state: "reading" };
    setResults(quiet);
    load(fields, { quiet, refresh: true });
  });
  const open = view.item !== undefined;
  const wasOpen = useRef(open);
  const readAgain = useEffectEvent(() => {
    setRound({ refresh: false });
    load(fields, { quiet: results });
  });
  useEffect(() => {
    if (wasOpen.current && !open) readAgain();
    wasOpen.current = open;
  }, [open]);
  useLayoutEffect(() => {
    if (!read) return;
    setResults((previous) =>
      Object.fromEntries(
        Object.entries(previous).map(([id, result]) => [
          id,
          result.state === "read" && repositoryKey(result.page.repository) === read.repository
            ? { ...result, rows: withRead(result.rows, read) }
            : result,
        ]),
      ),
    );
  }, [read]);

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
    registerActions("list", { refresh, search: tab === "runs" ? undefined : () => search.current }),
  );

  const seen = new Map<string, Project>();
  const own: Found[] = [];
  const lists: OpenList[] = [];
  const outside: Project[] = [];
  const accounts = new Map<string, Failure>();
  const limits = new Map<string, Failure>();
  const failures: { project: Project; failure: Failure }[] = [];
  let reading = 0;
  let checking = false;
  let more = false;
  let total = 0;
  let unreadable = 0;
  const successful: Project[] = [];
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
    successful.push(p);
    unreadable += result.page.unreadable;
    const repository = repositoryKey(result.page.repository);
    own.push(...found(p, { repository: result.page.repository, items: result.rows }));
    if (result.pending) reading++;
    if (result.pending === "checking") checking = true;
    if (result.page.next && !result.pending) more = true;
    if (seen.has(repository)) continue;
    seen.set(repository, p);
    total += result.page.total;
    lists.push({ project: p, total: result.page.total, more: !!result.page.next });
  }

  const settled = reading === 0 && Object.keys(results).length > 0;
  const whole = settled && loaded === fields && show === "everything" && !narrowed(valid);
  const around = useAround(source, lists, tab, fields.sort, { wanted: whole, round });
  const rows = whole
    ? withAround(own, people, around, fields.sort, read)
    : distinctRows(own).sort(inOrder(fields.sort));
  const groups = groupRows(
    rows.map(({ row, project, repository, address }) => {
      const item: ForgeView = {
        ...listView(project, tab),
        all: view.all,
        item: rowId(row),
        repository,
      };
      return {
        key: project.id + "/" + rowId(row),
        id: rowId(row),
        row,
        project,
        repository,
        address,
        asked: show === "needs-review" || isAsked(people, project.id, row),
        view: item,
        open: () => showView(item),
      };
    }),
    { tab, show, people, total: settled ? total : undefined, narrow: narrowed(valid), around },
  );
  useListed(
    onListed,
    groups,
    settled &&
      loaded === fields &&
      (!whole || around.known) &&
      (show !== "everything" || people.known),
  );
  const picks = usePicks({ groups, scope: fields, settled: settled && loaded === fields });
  const keyOf = (item?: ForgeView) => item?.item && item.project + "/" + item.item;
  const only = successful.length === 1 ? successful[0] : undefined;
  useLayoutEffect(() => {
    if (
      view.all === "default" &&
      !open &&
      settled &&
      only &&
      !failures.length &&
      !accounts.size &&
      !limits.size
    )
      replaceView(listView(only, tab));
  });

  return (
    <ListFrame
      tab={tab}
      onTab={(next) => showView(listFor(view, next))}
      fields={fields}
      change={change}
      search={tab === "runs" ? undefined : search}
      filters={
        <SharedFilters
          unreadable={unreadable}
          projects={projects}
          tab={tab}
          fields={fields}
          change={change}
        />
      }
      refresh={{ run: refresh, disabled: !valid }}
      foot={tab === "pullRequests" && <ClosingFoot picks={picks} list={list} />}
    >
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
        <p className="px-2.5" key={machine} role="alert">
          <Revealed controls text={failure.message} />
        </p>
      ))}
      {checking && (
        <p role="status" className="px-2.5 text-small text-muted">
          Showing previous data
        </p>
      )}
      <RowList
        listRef={list}
        tab={tab}
        count={rows.length}
        chosen={keyOf(view)}
        previewed={keyOf(preview)}
        picks={tab === "pullRequests" ? picks : undefined}
        groups={groups}
        moreOpen={
          (settled || tab === "runs") &&
          more &&
          loaded === fields && (
            <Button onClick={() => load(fields, { more: results })}>Load more</Button>
          )
        }
        moreEnded={
          whole && (
            <MoreEnded tab={tab} groups={groups} show={() => change({ ...fields, state: "all" })} />
          )
        }
      />
      {reading > 0 && rows.length === 0 && (
        <p className="px-2.5" role="status">
          {readingText(tab)}
        </p>
      )}
      {settled && rows.length === 0 && !accounts.size && seen.size > 0 && (
        <Empty tab={tab} fields={fields} change={change} />
      )}
      {failures.map(({ project, failure }) => (
        <div key={project.id} className="px-2.5 text-small text-muted">
          <Revealed controls text={project.name + ": " + failure.message} />
          <UpdateAfter failure={failure} machine={project.machine} updated={refresh} />
        </div>
      ))}
      {projects.length === 0 ? (
        <EmptyForge />
      ) : settled && outside.length === projects.length ? (
        <EmptyForge outside />
      ) : outside.length > 0 ? (
        <p className="px-2.5 text-small text-muted">
          <Revealed
            controls
            text={"Not on GitHub, so left out: " + outside.map((p) => p.name).join(", ") + "."}
          />
        </p>
      ) : null}
    </ListFrame>
  );
}
