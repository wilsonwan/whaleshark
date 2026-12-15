import { Ellipsis, Clock } from "lucide-react";
import type { ScheduleRun } from "@whaleshark/protocol";
import { useRef, useState, useSyncExternalStore } from "react";
import { showView } from "../history/history";
import { MachineChoice } from "../machines/MachineChoice";
import { useConnection, useSource, useSourceState } from "../sessions/data";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { Menu, MenuItem } from "../ui/Menu";
import { Revealed } from "../ui/Revealed";
import { Switch } from "../ui/Switch";
import { Actions, type Action } from "./Actions";
import type { Time } from "./form";
import { Target, useDetail } from "./Links";
import { Runs, when, outcomes } from "./Runs";
import { ScheduleError, updateAdvice, type Row, type Schedules } from "./source";

function timing(time: Time) {
  switch (time.kind) {
    case "every":
      return "Every " + time.minutes + " minutes";
    case "once":
      return "Once, " + when(time.at);
    case "daily":
      return (
        (time.days.length === 7 ? "Every day" : time.days.join(", ")) +
        " at " +
        time.times.join(", ") +
        ", " +
        time.zone
      );
  }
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
  if (!value)
    return error ? (
      <p role="alert">
        <Revealed text={error.message} controls /> <Button onClick={retry}>Retry</Button>
      </p>
    ) : (
      <Clock aria-label="Loading schedule" className="m-2 size-3.5 text-muted" />
    );
  const { name } = value;
  const edit = () => open({ kind: "edit", row, name });
  const review = () => open({ kind: "review", row, name });
  const remove = () => open({ kind: "delete", row, name });
  return (
    <div
      className={
        "action-row mx-1 rounded-lg px-2 py-1.5 text-small wrap-anywhere hover:bg-hover " +
        (selected ? "bg-surface-2 " : "") +
        (enabled ? "" : "text-muted")
      }
    >
      <div className="flex items-center gap-2">
        <Button
          aria-pressed={selected}
          data-schedule-row=""
          className="min-w-0 flex-1 justify-start! border-transparent! bg-transparent!"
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
      {value.disabledReason && (
        <p>
          <Revealed text={value.disabledReason} controls />
        </p>
      )}
      {value.waiting && (
        <Button
          disabled={disabled}
          aria-label={"Review script for " + name + " · Script needs approval"}
          onClick={review}
        >
          <Badge variant="approval">Script needs approval</Badge>
        </Button>
      )}
      <div className="flex flex-wrap items-baseline gap-x-3 px-2 text-meta text-muted">
        <p>{timing(value.trigger.time)}</p>
        {nextDueAt !== null && <p>Next {when(nextDueAt)}</p>}
      </div>
      <details className="px-2 text-meta text-muted">
        <summary className="cursor-pointer">
          {lastRun
            ? "Last run · " + outcomes[lastRun.outcome] + " · " + when(lastRun.at)
            : "Details"}
        </summary>
        <Target {...value} />
      </details>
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
  const navigation = useRef(0);
  const opener = useRef<HTMLElement | null>(null);
  const list = useRef<HTMLElement>(null);
  function open(value: Action, trigger?: HTMLElement | null) {
    navigation.current++;
    opener.current =
      trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    change(value);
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
              : "Could not change schedule.",
        );
    }
  }
  const current = selection ? rows.get(selection) : undefined;
  const offline = status.source === "server" && !status.live;
  const unavailable = old || offline || connection === undefined;
  return (
    <>
      {old || (offline && status.tooOld) ? (
        <p>{updateAdvice}</p>
      ) : offline && status.syncFailed ? (
        <p role="alert">
          Could not load schedules. <Button onClick={() => source.retryConnection()}>Retry</Button>
        </p>
      ) : unavailable ? (
        <p role="status">
          {offline && status.state.state === "connected" ? "Loading schedules…" : "Disconnected."}{" "}
          {notice}
        </p>
      ) : (
        <>
          <div className="flex items-center gap-2 p-2">
            <Button
              disabled={pending.has("") || rows.size >= 100}
              onClick={() => open({ kind: "new" })}
            >
              New schedule
            </Button>
            {(notice || error) && (
              <p role="alert">
                <Revealed text={notice || error} controls />
              </p>
            )}
          </div>
          <div className="flex min-h-0 flex-1 flex-wrap overflow-auto">
            <section
              ref={list}
              tabIndex={-1}
              aria-label="Schedules"
              className="min-w-0 flex-1 overflow-y-auto"
            >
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
  const state = useSourceState();
  const name = state?.machines.find((m) => m.id === machine)?.name ?? "This computer";
  return (
    <div className="mx-auto flex min-h-0 w-full max-w-6xl flex-1 flex-col gap-1 p-3">
      <MachineChoice onChoose={(machine) => showView({ kind: "schedules", machine })} />
      {source.schedules ? (
        <List key={linked} store={source.schedules} machine={name} linked={linked} />
      ) : (
        <p>Disconnected.</p>
      )}
    </div>
  );
}
