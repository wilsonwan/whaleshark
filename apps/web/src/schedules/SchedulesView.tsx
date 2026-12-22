import { ChevronDown, Ellipsis, Search } from "lucide-react";
import type { ScheduleRun } from "@whaleshark/protocol";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { AgentMark } from "../agent-line/AgentMark";
import { showView } from "../history/history";
import { MachineRecovery, PageMachine } from "../machines/MachineChoice";
import { useMachineName } from "../machines/name";
import { useKnownAgent } from "../new-session/agents";
import { ProjectIcon } from "../projects/ProjectIcon";
import {
  projectName,
  useConnection,
  useSessionReference,
  useSource,
  useSourceState,
} from "../sessions/data";
import { useMinuteClock } from "../sessions/SessionLists";
import { states } from "../sessions/SessionRow";
import { agoText } from "../sessions/time";
import { Button } from "../ui/Button";
import { Menu, MenuItem } from "../ui/Menu";
import { Revealed } from "../ui/Revealed";
import { SegmentedControl } from "../ui/SegmentedControl";
import { Switch } from "../ui/Switch";
import { asksFirst } from "../settings/confirmations";
import { Actions, type Action } from "./Actions";
import type { Draft } from "./Editor";
import { filters, shown, type Filter } from "./filter";
import { SessionLink, useDetail, whole } from "./Links";
import { Runs, when } from "./Runs";
import { TemplateGrid } from "./Templates";
import { dayText, whenText } from "./timing";
import { ScheduleError, updateAdvice, type Detail, type Row, type Schedules } from "./source";

type Outcome = NonNullable<Row["data"]["lastRun"]>["outcome"];

const lastRunWords = {
  starting: ["Starting", "working"],
  started: ["Done", "done"],
  sent: ["Done", "done"],
  "no-work": ["No work", "idle"],
  skipped: ["Skipped", "idle"],
  missed: ["Missed", "error"],
  failed: ["Failed", "error"],
  interrupted: ["Interrupted", "stopped"],
} as const satisfies Record<Outcome, readonly [string, keyof typeof states]>;

const explained = new Set<Outcome>(["failed", "missed", "skipped"]);

const [NeedsYouIcon, needsYou, needsYouColor] = states["needs-you"];
const approvalNeeded = needsYou + ": script approval";

function copyName(name: string) {
  return Array.from(name).slice(0, 53).join("") + " (copy)";
}

function When({ at, children }: { at: number; children: string }) {
  return (
    <time dateTime={new Date(at).toISOString()} title={when(at)}>
      {children}
    </time>
  );
}

function LastRun({ outcome, at, now }: NonNullable<Row["data"]["lastRun"]> & { now: number }) {
  const [word, state] = lastRunWords[outcome];
  const [Icon, , color] = states[state];
  return (
    <span className="inline-flex items-center gap-1">
      <Icon aria-hidden data-icon={state} className={"size-3.5 shrink-0 " + color} />
      <span>
        <span className={"font-medium " + color}>{word}</span> ·{" "}
        <When at={at}>{agoText(at, now)}</When>
      </span>
    </span>
  );
}

function useLastReason(store: Schedules, row: Row) {
  const [reason, set] = useState<{ row: Row; text: string }>();
  const outcome = row.data.lastRun?.outcome;
  useEffect(() => {
    if (!outcome || !explained.has(outcome)) return;
    const controller = new AbortController();
    store.runs(row, controller.signal, undefined, 1).then(
      ({ runs }) => {
        const text = runs.find((run) => run.schedule === row.id)?.reason;
        if (!controller.signal.aborted && text) set({ row, text });
      },
      () => undefined,
    );
    return () => controller.abort();
  }, [store, row, outcome]);
  return reason?.row === row ? reason.text : undefined;
}

function TargetLine({ target }: Pick<Detail, "target">) {
  const source = useSource();
  const state = useSourceState();
  const continued = target.kind === "self" ? whole(source, target.session) : undefined;
  useSessionReference(continued);
  const session = continued ? state?.sessions.find((s) => s.id === continued) : undefined;
  const project = target.kind === "new" ? whole(source, target.project) : session?.project;
  const agent = target.kind === "new" ? target.agent : (session?.agent ?? "");
  const known = useKnownAgent(source, agent);
  const name = project ? projectName(state, project) : undefined;
  return (
    <span className="inline-flex min-w-0 items-center gap-1">
      {project && name && <ProjectIcon project={project} name={name} size="size-3.5" />}
      {name && (
        <span className="truncate">
          <Revealed text={name} />
        </span>
      )}
      {agent && (
        <span role="img" aria-label={known?.name ?? agent} title={known?.name ?? agent}>
          <AgentMark agent={agent} size="size-3.5" />
        </span>
      )}
      {target.kind === "self" && (
        <span>
          continues <SessionLink id={target.session} plain />
        </span>
      )}
    </span>
  );
}

function RowFacts({ row, value, now }: { row: Row; value: Detail; now: number }) {
  const { nextDueAt, lastRun } = row.data;
  const { time } = value.trigger;
  return (
    <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-meta text-muted">
      <TargetLine target={value.target} />
      <span>{whenText(time, now)}</span>
      {nextDueAt !== null && time.kind !== "once" && (
        <span>
          Next <When at={nextDueAt}>{dayText(nextDueAt, now)}</When>
        </span>
      )}
      {lastRun && <LastRun {...lastRun} now={now} />}
    </p>
  );
}

function ScheduleRow({
  store,
  row,
  visible,
  found,
  disabled,
  starting,
  selected,
  select,
  open,
  run,
  toggle,
  duplicate,
}: {
  store: Schedules;
  row: Row;
  visible: boolean;
  found: (id: string, detail: Detail) => void;
  disabled: boolean;
  starting: boolean;
  selected: boolean;
  select: () => void;
  open: (action: Action, trigger?: HTMLElement | null) => void;
  run: () => void;
  toggle: (enabled: boolean) => void;
  duplicate: () => void;
}) {
  const menu = useRef<HTMLButtonElement>(null);
  const { value, error, retry } = useDetail(store, row);
  const reason = useLastReason(store, row);
  const { enabled } = row.data;
  const now = useMinuteClock();
  useEffect(() => {
    if (value) found(row.id, value);
  }, [found, row.id, value]);
  if (!visible) return null;
  if (!value)
    return error ? (
      <p role="alert" className="px-2.5 py-2">
        <Revealed text={error.message} controls /> <Button onClick={retry}>Retry</Button>
      </p>
    ) : (
      <p role="status" className="px-2.5 py-2 text-small text-muted">
        Loading automation…
      </p>
    );
  const { name } = value;
  const edit = () => open({ kind: "edit", row, name });
  const review = () => open({ kind: "review", row, name });
  const remove = () => open({ kind: "delete", row, name });
  return (
    <div
      className={
        "action-row flex flex-col gap-1 rounded-card px-2.5 py-2 text-small wrap-anywhere hover:bg-hover " +
        (selected ? "bg-fill-strong " : "") +
        (enabled ? "" : "text-muted")
      }
    >
      <div className="flex items-center gap-2">
        <Button
          aria-pressed={selected}
          data-schedule-row=""
          className="min-w-0 flex-1 justify-start! border-x-0! border-transparent! bg-transparent! px-0! font-medium"
          onClick={select}
          onKeyDown={(event) => {
            if (
              event.target !== event.currentTarget ||
              document.activeElement !== event.currentTarget ||
              event.nativeEvent.isComposing ||
              event.altKey ||
              event.ctrlKey ||
              event.metaKey ||
              event.shiftKey
            )
              return;
            const key = event.key;
            if (key === "ArrowDown" || key === "ArrowUp") {
              event.preventDefault();
              const buttons = Array.from(
                event.currentTarget
                  .closest("section")!
                  .querySelectorAll<HTMLElement>("[data-schedule-row]"),
              );
              buttons[
                buttons.indexOf(event.currentTarget) + (key === "ArrowDown" ? 1 : -1)
              ]?.focus();
            } else if (!disabled && (key === "Enter" || key === "Delete" || key === "r")) {
              event.preventDefault();
              if (!event.repeat && !(key === "r" && starting))
                (key === "Enter" ? edit : key === "Delete" ? remove : run)();
            }
          }}
        >
          <Revealed text={name} controls />
        </Button>
        <Switch
          aria-label={"Run " + name + " on schedule"}
          checked={enabled}
          disabled={disabled}
          onCheckedChange={toggle}
        />
        <Menu
          trigger={
            <Button
              className="row-action"
              ref={menu}
              disabled={disabled}
              aria-label={"Actions for " + name}
            >
              <Ellipsis className="size-4" />
            </Button>
          }
        >
          <MenuItem disabled={starting} onClick={run}>
            Run now
          </MenuItem>
          <MenuItem onClick={() => open({ kind: "edit", row, name }, menu.current)}>Edit</MenuItem>
          <MenuItem disabled={value.waiting} onClick={duplicate}>
            Duplicate
          </MenuItem>
          {value.waiting && (
            <MenuItem onClick={() => open({ kind: "review", row, name }, menu.current)}>
              Review script
            </MenuItem>
          )}
          <MenuItem onClick={() => open({ kind: "delete", row, name }, menu.current)}>
            Delete
          </MenuItem>
        </Menu>
      </div>
      <RowFacts row={row} value={value} now={now} />
      {value.disabledReason && (
        <p className="text-meta text-muted">
          <Revealed text={value.disabledReason} controls />
        </p>
      )}
      {reason && (
        <p className="text-meta text-error">
          <Revealed text={reason} controls />
        </p>
      )}
      {value.waiting && (
        <button
          type="button"
          disabled={disabled}
          aria-label={"Review script for " + name + " · " + approvalNeeded}
          onClick={review}
          className={
            "group/review flex w-fit max-w-full items-center gap-1 rounded-row text-left text-meta font-medium disabled:opacity-45 " +
            needsYouColor
          }
        >
          <NeedsYouIcon aria-hidden data-icon="needs-you" className="size-3.5 shrink-0" />
          <span>{approvalNeeded}</span>
          <span className="ml-1 shrink-0 rounded-full bg-control px-2 text-primary transition-colors group-enabled/review:group-hover/review:bg-hover">
            Review
          </span>
        </button>
      )}
    </div>
  );
}

function OfflineRow({ row, value }: { row: Row; value: Detail | undefined }) {
  const now = useMinuteClock();
  return (
    <div className="flex flex-col gap-1 rounded-card px-2.5 py-2 text-small wrap-anywhere">
      <span className="font-medium">
        {value ? <Revealed text={value.name} controls /> : "An automation"}
        {row.data.enabled ? "" : " · Off"}
      </span>
      {value && <RowFacts row={row} value={value} now={now} />}
    </div>
  );
}

function Header({ children }: { children?: ReactNode }) {
  return (
    <>
      <div className="flex min-h-8 flex-wrap items-center gap-2 px-2.5">
        <PageMachine onChoose={(machine) => showView({ kind: "schedules", machine })} />
        {children && <div className="ml-auto">{children}</div>}
      </div>
      <div className="flex flex-col gap-2 px-2.5 empty:hidden">
        <MachineRecovery />
      </div>
    </>
  );
}

function Empty({
  machine,
  disabled,
  start,
}: {
  machine: string;
  disabled: boolean;
  start: (draft?: Draft) => void;
}) {
  return (
    <div className="flex flex-col gap-4 overflow-y-auto px-2.5 py-4">
      <div className="flex flex-col gap-1">
        <h2 className="text-title">No automations on {machine} yet</h2>
        <p className="text-muted">
          An automation sends a prompt to an agent at the times you choose, in a new session or one
          you continue, and keeps a history of each run.
        </p>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-medium">Start from a template</h3>
        <Button variant="primary" disabled={disabled} onClick={() => start()}>
          New automation
        </Button>
      </div>
      <TemplateGrid choose={start} />
    </div>
  );
}

function List({ store, machine, linked }: { store: Schedules; machine: string; linked?: string }) {
  const status = useConnection();
  const source = useSource();
  const { rows, old, pending, starting, notice, connection, generation } = useSyncExternalStore(
    store.subscribe,
    store.snapshot,
    store.snapshot,
  );
  const [selection, select] = useState<string | undefined>(linked);
  const [manual, show] = useState<{ run: ScheduleRun; generation: number }>();
  const [action, change] = useState<Action>();
  const [error, report] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [details, setDetails] = useState<ReadonlyMap<string, Detail>>(new Map());
  const found = useCallback(
    (id: string, detail: Detail) =>
      setDetails((known) => (known.get(id) === detail ? known : new Map(known).set(id, detail))),
    [],
  );
  const navigation = useRef(0);
  const opener = useRef<HTMLElement | null>(null);
  const list = useRef<HTMLElement>(null);
  const creator = useRef<HTMLButtonElement>(null);
  function open(value: Action, trigger?: HTMLElement | null) {
    if (value.kind === "delete" && !asksFirst("deleteAutomation")) {
      void remove(value.row);
      return;
    }
    navigation.current++;
    opener.current =
      trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    change(value);
  }
  async function remove(row: Row) {
    report("");
    try {
      await store.write(row, "schedules.delete", { id: row.id });
    } catch (problem) {
      report(problem instanceof Error ? problem.message : "Could not delete the automation.");
    }
  }
  function failure(problem: unknown) {
    return problem instanceof ScheduleError && problem.code === "busy"
      ? "Cannot start another run yet. " + problem.message
      : problem instanceof Error
        ? problem.message
        : "Could not change the automation.";
  }
  async function perform(row: Row, enabled?: boolean) {
    const visit = enabled === undefined ? ++navigation.current : navigation.current;
    report("");
    try {
      if (enabled !== undefined)
        await store.write(row, "schedules.update", { id: row.id, enabled });
      else {
        const { run } = await store.write(row, "schedules.runNow", { id: row.id });
        if (
          visit === navigation.current &&
          store.snapshot().rows.has(row.id) &&
          run.schedule === row.id
        ) {
          show({ run, generation });
          select(row.id);
        }
      }
    } catch (problem) {
      if (visit !== navigation.current) return;
      if (
        enabled === undefined &&
        problem instanceof ScheduleError &&
        problem.code === "not_allowed" &&
        store.snapshot().rows.has(row.id)
      )
        open({ kind: "review", row, name: "" });
      else report(failure(problem));
    }
  }
  async function duplicate(row: Row) {
    report("");
    try {
      const { name, prompt, trigger, target, check } = await store.get(
        row,
        new AbortController().signal,
      );
      await store.write(undefined, "schedules.create", {
        name: copyName(name),
        enabled: false,
        prompt,
        trigger,
        target,
        ...(check?.approved && { script: check.script }),
      });
    } catch (problem) {
      report(failure(problem));
    }
  }
  const current = selection ? rows.get(selection) : undefined;
  const offline = status.source === "server" && !status.live;
  const unavailable = old || offline || connection === undefined;
  const all = [...rows.values()];
  const visible = new Set(
    all
      .filter((row) => shown(row, details.get(row.id) ?? store.known(row.id), filter, query))
      .map((row) => row.id),
  );
  const creating = pending.has("") || rows.size >= 100;
  const start = (draft?: Draft, trigger?: HTMLElement | null) =>
    open(draft ? { kind: "new", draft } : { kind: "new" }, trigger);
  return (
    <>
      <Header>
        {!unavailable && rows.size > 0 && (
          <Menu
            align="end"
            trigger={
              <Button
                ref={creator}
                variant="primary"
                disabled={creating}
                className="whitespace-nowrap"
              >
                New automation
                <ChevronDown aria-hidden className="ml-1 inline size-3.5" />
              </Button>
            }
          >
            <MenuItem onClick={() => start(undefined, creator.current)}>Blank automation</MenuItem>
            <MenuItem onClick={() => open({ kind: "templates" }, creator.current)}>
              From a template…
            </MenuItem>
          </Menu>
        )}
      </Header>
      {old || (offline && status.tooOld) ? (
        <p className="px-2.5">{updateAdvice}</p>
      ) : offline && status.syncFailed ? (
        <p role="alert" className="px-2.5">
          Could not load automations.{" "}
          <Button onClick={() => source.retryConnection()}>Retry</Button>
        </p>
      ) : unavailable ? (
        <>
          <p role="status" className="px-2.5 text-muted">
            {rows.size > 0
              ? "Showing the last list read."
              : offline && status.state.state === "connected"
                ? "Loading automations…"
                : "Disconnected."}{" "}
            {notice}
          </p>
          {rows.size > 0 && (
            <section aria-label="Automations" inert className="overflow-y-auto opacity-60">
              {all.map((row) => (
                <OfflineRow key={row.id} row={row} value={store.known(row.id)} />
              ))}
            </section>
          )}
        </>
      ) : (
        <>
          {(notice || error) && (
            <p role="alert" className="px-2.5">
              <Revealed text={notice || error} controls />
            </p>
          )}
          {rows.size === 0 ? (
            <Empty machine={machine} disabled={creating} start={start} />
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2 px-2.5 py-1">
                <label className="flex h-8.5 min-w-48 flex-1 items-center gap-2 rounded-row bg-control px-3 text-muted transition-colors focus-within:outline-2 focus-within:outline-accent hover:bg-control-hover">
                  <Search aria-hidden className="size-4 shrink-0" />
                  <input
                    type="search"
                    aria-label="Search automations"
                    placeholder="Search automations"
                    className="min-w-0 flex-1 bg-transparent text-primary outline-none"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                  />
                </label>
                <SegmentedControl
                  aria-label="Show"
                  options={Object.entries(filters).map(([value, label]) => ({
                    value: value as Filter,
                    label,
                  }))}
                  value={filter}
                  onValueChange={setFilter}
                />
              </div>
              <div className="flex min-h-0 flex-1 flex-wrap content-start gap-2 overflow-auto">
                <section
                  ref={list}
                  tabIndex={-1}
                  aria-label="Automations"
                  className="min-w-0 flex-[1_1_18rem] overflow-y-auto"
                >
                  {all.map((row) => (
                    <ScheduleRow
                      key={generation + row.id}
                      row={row}
                      store={store}
                      visible={visible.has(row.id)}
                      found={found}
                      selected={row === current}
                      select={() => {
                        navigation.current++;
                        select(row.id);
                      }}
                      starting={starting.has(row.id)}
                      disabled={pending.has(row.id) || !!action}
                      open={open}
                      run={() => void perform(row)}
                      toggle={(enabled) => void perform(row, enabled)}
                      duplicate={() => void duplicate(row)}
                    />
                  ))}
                  {visible.size === 0 && (
                    <p className="px-2.5 py-2 text-muted">
                      {query.trim()
                        ? `No automations match “${query.trim()}”.`
                        : "No automations match."}
                    </p>
                  )}
                </section>
                {current && (
                  <Runs
                    key={generation + current.id}
                    store={store}
                    row={current}
                    name={(details.get(current.id) ?? store.known(current.id))?.name}
                    manual={
                      manual?.generation === generation && manual.run.schedule === current.id
                        ? manual.run
                        : undefined
                    }
                  />
                )}
              </div>
            </>
          )}
        </>
      )}
      {action && (!unavailable || action.kind === "edit" || action.kind === "new") && (
        <Actions
          unavailable={unavailable}
          store={store}
          action={action}
          machine={machine}
          close={() => change((current) => (current === action ? undefined : current))}
          start={(draft) => change({ kind: "new", draft })}
          focus={() => (opener.current?.isConnected ? opener.current : list.current)}
        />
      )}
    </>
  );
}
export function SchedulesView({ machine, linked }: { machine: string; linked?: string }) {
  const source = useSource();
  const name = useMachineName(machine) ?? machine;
  return (
    <div className="mx-auto flex min-h-0 w-full max-w-6xl flex-1 flex-col gap-1 p-3">
      {source.schedules ? (
        <List key={linked} store={source.schedules} machine={name} linked={linked} />
      ) : (
        <>
          <Header />
          <p className="px-2.5">Disconnected.</p>
        </>
      )}
    </div>
  );
}
