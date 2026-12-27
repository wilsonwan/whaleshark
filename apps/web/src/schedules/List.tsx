import { CalendarClock, CirclePlay, CircleX, Search } from "lucide-react";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  listFamilies,
  projectName,
  runState,
  states,
  type RunState,
  type Session,
  useMinuteClock,
  useSource,
  useSourceState,
} from "../sessions";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import { Input } from "../ui/Input";
import { moveAmongRows, useListBeside } from "../ui/ListDetail";
import { AnchoredMenu } from "../ui/Menu";
import { Revealed } from "../ui/Revealed";
import { Select } from "../ui/Select";
import { filters, shown, type Filter } from "./filter";
import { useDetail, whole } from "./Links";
import { MoreItems } from "./MoreItems";
import { lastResult, type LastResult } from "./results";
import { when } from "./Runs";
import type { Detail, Row, Schedules } from "./source";
import { nextFull, nextShort, whenText } from "./timing";

const icons = {
  asks: states["needs-you"],
  working: [CirclePlay, "text-working"],
  failed: [CircleX, "text-error"],
  quiet: [CalendarClock, "text-muted"],
} as const;

export interface RowActions {
  open: (id: string) => void;
  run: (row: Row) => void;
  duplicate: (row: Row) => void;
  remove: (row: Row) => void;
}

function useProjectOf(target: Detail["target"]) {
  const source = useSource();
  const state = useSourceState();
  const id =
    target.kind === "new"
      ? whole(source, target.project)
      : state?.sessions.find((s) => s.id === whole(source, target.session))?.project;
  return id === undefined ? undefined : projectName(state, id);
}

function AutomationRow({
  row,
  value,
  latest,
  currentRun,
  earlier,
  chosen,
  tabbable,
  current,
  onUse,
  onOpen,
  onKey,
  onMenu,
}: {
  row: Row;
  value: Detail;
  latest: Session | undefined;
  currentRun: RunState | undefined;
  earlier: RunState | undefined;
  /** The one shown beside the list. */
  chosen: boolean;
  /** The one row in the tab order. */
  tabbable: boolean;
  /** The row last used, which takes the focus on the way back to the list. */
  current: boolean;
  onUse: () => void;
  onOpen: () => void;
  onKey: (key: string) => void;
  onMenu: (point: { x: number; y: number }) => void;
}) {
  const now = useMinuteClock();
  const project = useProjectOf(value.target);
  const { enabled, nextDueAt, lastRun } = row.data;
  const result: LastResult | undefined = lastRun
    ? lastResult(lastRun, now, earlier, latest, currentRun)
    : undefined;
  const tone = result?.tone ?? "quiet";
  const [Icon, color] = icons[lastRun?.outcome === "missed" ? "quiet" : tone];
  const place = [project, whenText(value.trigger.time, now)].filter(Boolean).join(" · ");
  const next = enabled ? (nextDueAt === null ? "" : nextShort(nextDueAt, now)) : "Off";
  const name = [
    value.name,
    place.replace(" · ", ", "),
    enabled ? nextDueAt !== null && "next " + nextFull(nextDueAt, now) : "off",
    result?.activity,
    result && (result.text.startsWith("Last run") ? result.text : "last run: " + result.text),
  ]
    .filter(Boolean)
    .join(", ");
  return (
    <button
      type="button"
      data-row={row.id}
      data-current={current ? "" : undefined}
      data-tone={tone}
      tabIndex={tabbable ? 0 : -1}
      aria-current={chosen || undefined}
      aria-label={name}
      className={cx(
        "flex w-full min-w-0 cursor-default items-start gap-2.5 rounded-row px-2.5 py-2 text-left outline-offset-[-2px] transition-colors select-none",
        chosen ? "bg-chosen" : "hover:bg-hover",
      )}
      onFocus={onUse}
      onClick={onOpen}
      onContextMenu={(event) => {
        event.preventDefault();
        onMenu({ x: event.clientX, y: event.clientY });
      }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.repeat) return;
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        if (event.key !== "Delete" && event.key !== "r") return;
        event.preventDefault();
        onKey(event.key);
      }}
    >
      <Icon aria-hidden className={cx("mt-0.5 size-4 shrink-0", color)} strokeWidth={1.75} />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex h-5 items-center gap-2">
          <span className={cx("min-w-0 flex-1 truncate text-ui", !enabled && "text-muted")}>
            <Revealed text={value.name} controls />
          </span>
          <span
            className="shrink-0 text-meta text-muted"
            title={enabled && nextDueAt !== null ? when(nextDueAt) : undefined}
          >
            {next}
          </span>
        </span>
        <span className="flex h-4.5 items-center gap-2 text-small text-muted">
          <span className="min-w-0 flex-1 truncate">
            <Revealed text={place} controls />
          </span>
          {lastRun && result && (
            <span
              title={when(lastRun.at)}
              className={cx(
                "shrink-0",
                tone === "asks" && "text-appr-badge-fg",
                tone === "failed" && "text-error",
                tone === "working" && "text-working",
              )}
            >
              {result.text}
            </span>
          )}
        </span>
      </span>
    </button>
  );
}

function ReadRow({
  store,
  row,
  offline,
  onRead,
  children,
}: {
  store: Schedules;
  row: Row;
  offline: boolean;
  onRead: () => void;
  children: (value: Detail) => ReactNode;
}) {
  const read = useDetail(store, offline ? undefined : row);
  const value = read.value ?? store.known(row.id);
  const named = useEffectEvent(onRead);
  useLayoutEffect(() => {
    if (read.value) named();
  }, [read.value]);
  if (value) return children(value);
  if (read.error)
    return (
      <div role="alert" className="flex flex-wrap items-center gap-2 px-2.5 py-2">
        <Revealed text={read.error.message} controls />
        <Button size="small" onClick={read.retry}>
          Retry
        </Button>
      </div>
    );
  return offline ? (
    <p className="px-2.5 py-2 text-muted">An automation{row.data.enabled ? "" : " · Off"}</p>
  ) : (
    <p role="status" className="px-2.5 py-2 text-small text-muted">
      Loading automation…
    </p>
  );
}

function MissingRun({ store, row }: { store: Schedules; row: Row }) {
  const source = useSource();
  useEffect(() => {
    const controller = new AbortController();
    let release: (() => void) | undefined;
    void store.lastSession(row, controller.signal).then(
      (id) => {
        if (id && !controller.signal.aborted) release = source.showReference(whole(source, id));
      },
      () => {},
    );
    return () => {
      controller.abort();
      release?.();
    };
  }, [source, store, row]);
  return null;
}

export function AutomationList({
  store,
  create,
  rows,
  chosen: opened,
  previewed,
  onListed,
  offline,
  busy,
  starting,
  actions,
}: {
  store: Schedules;
  /** Stands after the search and the filter. */
  create: ReactNode;
  rows: readonly Row[];
  chosen: string | undefined;
  /** The one that stands beside the list without being opened, where there is room. */
  previewed: string | undefined;
  /** Told the automations shown, in their order. */
  onListed: (ids: readonly string[]) => void;
  /** Shows what was last read, and changes nothing. */
  offline: boolean;
  busy: (id: string) => boolean;
  starting: ReadonlySet<string>;
  actions: RowActions;
}) {
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [, read] = useState(0);
  const beside = useListBeside();
  const chosen = opened ?? (beside ? previewed : undefined);
  const [used, use] = useState(chosen);
  const [before, setBefore] = useState(chosen);
  if (chosen !== before) {
    setBefore(chosen);
    if (chosen !== undefined) use(chosen);
  }
  const [menu, setMenu] = useState<{ id: string; at: { x: number; y: number }; open: boolean }>();
  const list = useRef<HTMLUListElement>(null);
  const sessions = useSourceState()?.sessions;
  const runs = useMemo(() => {
    const tree = listFamilies(sessions);
    const lastRuns = new Map(rows.map((row) => [row.id, row.data.lastRun]));
    const earlier = new Map<string, RunState>();
    const current = new Map<string, RunState>();
    const latest = new Map<string, Session>();
    for (const session of sessions ?? []) {
      const { automation } = session;
      if (!automation) continue;
      const previous = latest.get(automation);
      if (!previous || previous.created < session.created) latest.set(automation, session);
      const last = lastRuns.get(automation);
      const found = last?.outcome === "started" && session.created >= last.at ? current : earlier;
      const state = found.get(automation) !== "needs-you" && runState(session, tree);
      if (state) found.set(automation, state);
    }
    return { earlier, current, latest };
  }, [sessions, rows]);
  const visible = rows.filter((row) =>
    shown(row, store.known(row.id), filter, query, runs.latest.get(row.id)),
  );
  const ids = new Set(visible.map((row) => row.id));
  const order = [...ids].join("\n");
  const tell = useEffectEvent(() => onListed([...ids]));
  useEffect(() => tell(), [order]);
  const tabbable = used !== undefined && ids.has(used) ? used : visible[0]?.id;
  const menuRow = rows.find((row) => row.id === menu?.id);
  if (menu && !store.known(menu.id)) setMenu(undefined);
  const point = menu?.at;
  const anchor = useMemo(
    () =>
      point ? { getBoundingClientRect: () => DOMRect.fromRect({ x: point.x, y: point.y }) } : null,
    [point],
  );
  return (
    <>
      {!offline &&
        rows.map((row) => {
          const last = row.data.lastRun;
          const session = runs.latest.get(row.id);
          return (
            row.id !== opened &&
            last?.outcome === "started" &&
            (!session || session.created < last.at) && (
              <MissingRun key={row.id} row={row} store={store} />
            )
          );
        })}
      <div className="flex shrink-0 items-center gap-1 px-3 pt-1 pb-2">
        <div className="relative min-w-0 flex-1">
          <Search
            aria-hidden
            className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-subtle"
          />
          <Input
            type="search"
            className="pl-8.5"
            aria-label="Search automations"
            placeholder="Search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
        <Select
          aria-label="Show"
          className="w-auto! shrink-0 not-hover:not-data-popup-open:bg-transparent!"
          items={Object.entries(filters).map(([value, label]) => ({
            value: value as Filter,
            label,
          }))}
          value={filter}
          onValueChange={setFilter}
        />
        {create}
      </div>
      <ul
        ref={list}
        data-focus=""
        tabIndex={-1}
        aria-label={`Automations (${visible.length})`}
        className="flex min-h-0 flex-1 flex-col overflow-y-auto px-2 pb-3 outline-none"
        onKeyDown={moveAmongRows}
      >
        {rows.map((row) => (
          <li key={row.id} hidden={!ids.has(row.id)}>
            <ReadRow
              store={store}
              row={row}
              offline={offline}
              onRead={() => read((count) => count + 1)}
            >
              {(value) =>
                ids.has(row.id) && (
                  <AutomationRow
                    row={row}
                    value={value}
                    latest={runs.latest.get(row.id)}
                    currentRun={runs.current.get(row.id)}
                    earlier={runs.earlier.get(row.id)}
                    chosen={row.id === chosen}
                    tabbable={row.id === tabbable}
                    current={row.id === used}
                    onUse={() => use(row.id)}
                    onOpen={() => actions.open(row.id)}
                    onKey={(key) => {
                      if (offline || busy(row.id)) return;
                      if (key === "Delete") actions.remove(row);
                      else if (!starting.has(row.id)) actions.run(row);
                    }}
                    onMenu={(at) => {
                      if (offline) return;
                      use(row.id);
                      setMenu({ id: row.id, at, open: true });
                    }}
                  />
                )
              }
            </ReadRow>
          </li>
        ))}
        {visible.length === 0 && (
          <li className="px-2.5 py-2 text-muted">
            {query.trim() ? `No automations match “${query.trim()}”.` : "No automations match."}
          </li>
        )}
      </ul>
      {menu && menuRow && (
        <AnchoredMenu
          open={menu.open}
          anchor={anchor}
          onClose={() => setMenu((now) => now && { ...now, open: false })}
          finalFocus={() =>
            list.current?.querySelector<HTMLElement>(`[data-row="${menu.id}"]`) ?? true
          }
        >
          <MoreItems
            waiting={!!store.known(menuRow.id)?.waiting}
            disabled={offline || busy(menuRow.id)}
            duplicate={() => actions.duplicate(menuRow)}
            remove={() => actions.remove(menuRow)}
          />
        </AnchoredMenu>
      )}
    </>
  );
}
