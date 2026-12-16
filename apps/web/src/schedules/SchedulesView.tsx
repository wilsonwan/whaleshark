import { ChevronRight, Ellipsis, Clock } from "lucide-react";
import type { ScheduleRun } from "@whaleshark/protocol";
import { useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { showView } from "../history/history";
import { MachineRecovery, PageMachine } from "../machines/MachineChoice";
import { useMachineName } from "../machines/name";
import { useConnection, useSource } from "../sessions/data";
import { useMinuteClock } from "../sessions/SessionLists";
import { states } from "../sessions/SessionRow";
import { agoText, aheadText } from "../sessions/time";
import { Button } from "../ui/Button";
import { Menu, MenuItem } from "../ui/Menu";
import { Revealed } from "../ui/Revealed";
import { Switch } from "../ui/Switch";
import { asksFirst } from "../settings/confirmations";
import { Actions, type Action } from "./Actions";
import { Target, useDetail } from "./Links";
import { Runs, when, outcomes } from "./Runs";
import { repeatText } from "./timing";
import { ScheduleError, updateAdvice, type Row, type Schedules } from "./source";

const outcomeStates = {
  starting: "working",
  started: "done",
  sent: "done",
  "no-work": "idle",
  skipped: "idle",
  missed: "error",
  failed: "error",
  interrupted: "stopped",
} as const satisfies Record<keyof typeof outcomes, keyof typeof states>;

const [NeedsYouIcon, needsYou, needsYouColor] = states["needs-you"];
const approvalNeeded = needsYou + ": script approval";

function When({ at, children }: { at: number; children: string }) {
  return (
    <time dateTime={new Date(at).toISOString()} title={when(at)}>
      {children}
    </time>
  );
}

function LastRun({ outcome, at, now }: NonNullable<Row["data"]["lastRun"]> & { now: number }) {
  const state = outcomeStates[outcome];
  const [Icon, , color] = states[state];
  return (
    <>
      <Icon aria-hidden data-icon={state} className={"size-3.5 shrink-0 " + color} />
      <span>
        <span className={"font-medium " + color}>{outcomes[outcome]}</span> · Last run{" "}
        <When at={at}>{agoText(at, now)}</When>
      </span>
    </>
  );
}

function ScheduleRow({
  store,
  row,
  disabled,
  starting,
  selected,
  select,
  open,
  run,
  toggle,
}: {
  store: Schedules;
  row: Row;
  disabled: boolean;
  starting: boolean;
  selected: boolean;
  select: () => void;
  open: (action: Action, trigger?: HTMLElement | null) => void;
  run: () => void;
  toggle: (enabled: boolean) => void;
}) {
  const menu = useRef<HTMLButtonElement>(null);
  const { value, error, retry } = useDetail(store, row);
  const { enabled, nextDueAt, lastRun } = row.data;
  const now = useMinuteClock();
  if (!value)
    return error ? (
      <p role="alert" className="px-2.5 py-2">
        <Revealed text={error.message} controls /> <Button onClick={retry}>Retry</Button>
      </p>
    ) : (
      <Clock aria-label="Loading automation" className="mx-2.5 my-2 size-3.5 text-muted" />
    );
  const { name } = value;
  const { time } = value.trigger;
  const edit = () => open({ kind: "edit", row, name });
  const review = () => open({ kind: "review", row, name });
  const remove = () => open({ kind: "delete", row, name });
  return (
    <div
      className={
        "action-row flex flex-col gap-1 rounded-lg px-2.5 py-2 text-small wrap-anywhere hover:bg-hover " +
        (selected ? "bg-surface-2 " : "") +
        (enabled ? "" : "text-muted")
      }
    >
      <div className="flex items-center gap-2">
        <Button
          aria-pressed={selected}
          data-schedule-row=""
          className="min-w-0 flex-1 justify-start! border-x-0! border-transparent! bg-transparent! px-0!"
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
          <MenuItem onClick={() => open({ kind: "edit", row, name }, menu.current)}>Edit</MenuItem>
          <MenuItem disabled={starting} onClick={run}>
            Run now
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
      <p className="text-meta text-muted">
        {time.kind === "once" ? (
          <>
            Once, <When at={time.at}>{aheadText(time.at, now)}</When>
          </>
        ) : (
          <>
            <span>{repeatText(time)}</span>
            {nextDueAt !== null && (
              <>
                {" · Next "}
                <When at={nextDueAt}>{aheadText(nextDueAt, now)}</When>
              </>
            )}
          </>
        )}
      </p>
      {value.disabledReason && (
        <p className="text-meta text-muted">
          <Revealed text={value.disabledReason} controls />
        </p>
      )}
      <details className="group/details text-meta text-muted">
        <summary className="flex w-fit cursor-pointer items-center gap-1">
          {lastRun ? <LastRun {...lastRun} now={now} /> : "Details"}
          <ChevronRight aria-hidden className="size-3 shrink-0 group-open/details:rotate-90" />
        </summary>
        <Target {...value} />
      </details>
      {value.waiting && (
        <button
          type="button"
          disabled={disabled}
          aria-label={"Review script for " + name + " · " + approvalNeeded}
          onClick={review}
          className={
            "group/review flex w-fit max-w-full items-center gap-1 rounded-md text-left text-meta font-medium disabled:opacity-45 " +
            needsYouColor
          }
        >
          <NeedsYouIcon aria-hidden data-icon="needs-you" className="size-3.5 shrink-0" />
          <span>{approvalNeeded}</span>
          <span className="ml-1 shrink-0 rounded-md border border-line-strong bg-elevated px-1.5 text-primary transition-colors group-enabled/review:group-hover/review:bg-hover">
            Review
          </span>
        </button>
      )}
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
  const navigation = useRef(0);
  const opener = useRef<HTMLElement | null>(null);
  const list = useRef<HTMLElement>(null);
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
      else
        report(
          problem instanceof ScheduleError && problem.code === "busy"
            ? "Cannot start another run yet. " + problem.message
            : problem instanceof Error
              ? problem.message
              : "Could not change the automation.",
        );
    }
  }
  const current = selection ? rows.get(selection) : undefined;
  const offline = status.source === "server" && !status.live;
  const unavailable = old || offline || connection === undefined;
  return (
    <>
      <Header>
        {!unavailable && (
          <Button
            variant="primary"
            disabled={pending.has("") || rows.size >= 100}
            onClick={() => open({ kind: "new" })}
          >
            New automation
          </Button>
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
        <p role="status" className="px-2.5">
          {offline && status.state.state === "connected" ? "Loading automations…" : "Disconnected."}{" "}
          {notice}
        </p>
      ) : (
        <>
          {(notice || error) && (
            <p role="alert" className="px-2.5">
              <Revealed text={notice || error} controls />
            </p>
          )}
          <div className="flex min-h-0 flex-1 flex-wrap gap-2 overflow-auto">
            <section
              ref={list}
              tabIndex={-1}
              aria-label="Automations"
              className="min-w-0 flex-[1_1_18rem] overflow-y-auto"
            >
              {rows.size === 0 && (
                <p className="px-2.5 py-2 text-muted">No automations on this connection yet.</p>
              )}
              {[...rows.values()].map((row) => (
                <ScheduleRow
                  key={generation + row.id}
                  row={row}
                  store={store}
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
                />
              ))}
            </section>
            {current && (
              <Runs
                key={generation + current.id}
                store={store}
                row={current}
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
      {action && (!unavailable || action.kind === "edit" || action.kind === "new") && (
        <Actions
          unavailable={unavailable}
          store={store}
          action={action}
          machine={machine}
          close={() => change((current) => (current === action ? undefined : current))}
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
