import { useEffect, useMemo, useRef, useState } from "react";
import type { SessionPort } from "@whaleshark/protocol";
import { useOpenAddress } from "../browser";
import {
  families,
  openSession,
  ready,
  sessionOn,
  useConnection,
  useSource,
  useSourceState,
  type Outcome,
  type Session,
} from "../sessions";
import { openTask, showTask } from "../subagents";
import { StopSubagent, type SubagentItem, useFeed, useSubagentStop } from "../timeline";
import { cx } from "../ui/classes";
import { Popover } from "../ui/Popover";
import { Revealed } from "../ui/Revealed";
import { backgroundRows, isRunning, ranFor, shownRows, type BackgroundRow } from "./rows";

const stateWords = {
  running: { word: "Running", look: "text-accent" },
  done: { word: "Done", look: undefined },
  failed: { word: "Failed", look: "text-error" },
  stopped: { word: "Stopped", look: undefined },
} as const;

function useNow() {
  const [now, tick] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => tick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** The ports of what runs, asked for when the list opens and when something else runs. */
function usePorts(session: Session, rows: readonly BackgroundRow[]) {
  const source = useSource();
  const [ports, setPorts] = useState<readonly SessionPort[]>([]);
  const commands = rows
    .flatMap((row) =>
      row.kind === "entry" && row.entry.kind === "command" && isRunning(row) ? [row.key] : [],
    )
    .join(" ");
  useEffect(() => {
    if (!commands) return;
    let current = true;
    void source.listPorts(session.id).then((found) => {
      if (current && found.ok) setPorts(found.value);
    });
    return () => {
      current = false;
    };
  }, [source, session.id, commands]);
  return ports;
}

function Row({
  row,
  now,
  ports,
  open,
  openPort,
  stop,
}: {
  row: BackgroundRow;
  now: number;
  ports: readonly number[];
  open?: () => void;
  openPort?: (port: number) => Promise<void>;
  /** Absent where the agent cannot stop it alone. */
  stop?: () => Promise<Outcome<void>> | undefined;
}) {
  const place = useRef<HTMLLIElement>(null);
  const { word, look } = stateWords[row.state];
  const ran = ranFor(row, now);
  const command = row.kind === "entry" && row.entry.kind === "command";
  const name = (
    <span
      className={cx("line-clamp-2 wrap-anywhere", command ? "font-code text-small" : "text-ui")}
    >
      <Revealed text={row.name} />
    </span>
  );
  return (
    <li
      ref={place}
      tabIndex={-1}
      className="outline-none grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2"
    >
      <div className="flex min-w-0 flex-col py-1">
        {open ? (
          <button
            type="button"
            onClick={open}
            className="-mx-1.5 rounded-row px-1.5 text-left hover:bg-hover"
          >
            {name}
          </button>
        ) : (
          name
        )}
        <p className="flex min-w-0 items-baseline gap-1.5 text-small whitespace-nowrap text-muted">
          <span className={look}>{word}</span>
          {ran !== null && <span className="tabular-nums">{ran}</span>}
          {isRunning(row) &&
            ports.map((port) =>
              openPort ? (
                <button
                  key={port}
                  type="button"
                  onClick={() => void openPort(port)}
                  className="rounded-row text-accent hover:underline"
                >
                  Port {port}
                </button>
              ) : (
                <span key={port}>Port {port}</span>
              ),
            )}
          {isRunning(row) && row.doing && (
            <span className="min-w-0 truncate">
              <Revealed text={row.doing} />
            </span>
          )}
        </p>
      </div>
      {isRunning(row) && stop && (
        <StopSubagent name={row.name} enabled stop={stop} fallbackFocus={place} />
      )}
    </li>
  );
}

function BackgroundList({
  session,
  rows,
  stopTask,
  onLeave,
}: {
  session: Session;
  rows: readonly BackgroundRow[];
  stopTask: ReturnType<typeof useSubagentStop>;
  onLeave: () => void;
}) {
  const source = useSource();
  const connection = useConnection();
  const now = useNow();
  const ports = usePorts(session, rows);
  const browse = useOpenAddress(session);
  const opening = useRef<AbortController | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => () => opening.current?.abort(), [session.id]);
  const openPort =
    browse &&
    (async (port: number) => {
      opening.current?.abort();
      const controller = new AbortController();
      opening.current = controller;
      setFailed(false);
      const opened = await browse(port, controller.signal);
      if (controller.signal.aborted) return;
      if (opened) onLeave();
      else setFailed(true);
    });
  const online = connection.source === "sample" || connection.live;

  function stopOf(row: BackgroundRow) {
    if (!online) return;
    if (row.kind === "session") return () => source.stop(row.session.id);
    if (row.kind === "task" && row.item.on) {
      const { machine, session: there } = sessionOn(source.getState(), row.item.on);
      return there && machine && ready(machine.connection)
        ? () => source.stop(there.id)
        : undefined;
    }
    if (row.kind === "task") return stopTask?.enabled ? () => stopTask.stop(row.item) : undefined;
    return row.entry.canStop ? () => source.stopBackground(session.id, row.entry.id) : undefined;
  }

  function openOf(row: BackgroundRow) {
    const item = row.kind === "task" ? row.item.id : row.kind === "entry" && row.entry.item;
    if (row.kind !== "session" && !item) return;
    return () => {
      onLeave();
      if (row.kind === "session") openSession(source, row.session);
      else if (row.kind === "task") openTask(source, row.item);
      else if (item) showTask(item);
    };
  }

  return (
    <ul className="flex min-w-0 flex-col gap-1">
      {rows.map((row) => (
        <Row
          key={row.key}
          row={row}
          now={now}
          ports={ports.flatMap(({ port, background }) => (background === row.key ? [port] : []))}
          open={openOf(row)}
          openPort={openPort}
          stop={stopOf(row)}
        />
      ))}
      {failed && (
        <li role="alert" className="text-small text-error">
          Could not open the page.
        </li>
      )}
    </ul>
  );
}

const noChildren: readonly Session[] = [];

/** Counts what runs beside the conversation, and lists it. */
export function BackgroundPill({ session }: { session: Session }) {
  const state = useSourceState();
  const { view, feed } = useFeed(session.id);
  const stopTask = useSubagentStop(session, feed, view.reloads);
  const [open, setOpen] = useState(false);
  const [kept, setKept] = useState<readonly BackgroundRow[]>([]);
  const children = families(state?.sessions).descendants.get(session.id) ?? noChildren;
  const { items } = view.timeline;
  const tasks = useMemo(
    () => items.filter((item): item is SubagentItem => item.kind === "subagent"),
    [items],
  );
  const rows = useMemo(
    () => backgroundRows(session.background, children, tasks),
    [session.background, children, tasks],
  );
  const shown = open ? shownRows(kept, rows) : rows.filter(isRunning);
  useEffect(() => {
    setKept((before) => (open ? shownRows(before, rows) : []));
  }, [open, rows]);
  const running = shown.filter(isRunning).length;
  if (session.archivedAt !== null || shown.length === 0) return null;
  return (
    <div
      data-background
      className="pointer-events-none absolute inset-x-0 bottom-2 z-10 flex justify-center"
    >
      <Popover
        label="Running in the background"
        size="large"
        align="center"
        open={open}
        onOpenChange={setOpen}
        trigger={
          <button
            type="button"
            className="floating-layer pointer-events-auto flex h-7 items-center gap-2 rounded-full px-3 text-small text-muted hover:bg-hover"
          >
            {running > 0 && <span aria-hidden className="size-1.5 rounded-full bg-accent" />}
            {running > 0 ? `${running} running` : "Nothing runs now"}
          </button>
        }
      >
        <BackgroundList
          session={session}
          rows={shown}
          stopTask={stopTask}
          onLeave={() => setOpen(false)}
        />
      </Popover>
    </div>
  );
}
