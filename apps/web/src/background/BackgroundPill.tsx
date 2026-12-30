import { useEffect, useMemo, useRef, useState } from "react";
import type { SessionPort, Terminal } from "@whaleshark/protocol";
import { Terminal as TerminalIcon } from "lucide-react";
import { ServerList, useDiscovery, useOpenAddress } from "../browser";
import { showTerminal } from "../terminals";
import {
  openSession,
  ready,
  sessionOn,
  terminalWorking,
  useConnection,
  useShowBeside,
  useRemoteSubagent,
  useSource,
  type Outcome,
  type Session,
} from "../sessions";
import { useToolsPaneBeside } from "../shell";
import { openTask, showTask, useDescendants } from "../subagents";
import {
  StopSubagent,
  type SubagentItem,
  type TimelineItem,
  type useSubagentStop,
} from "../timeline";
import { cx } from "../ui/classes";
import { Revealed } from "../ui/Revealed";
import { backgroundRows, isRunning, ranFor, shownRows, type BackgroundRow } from "./rows";

const stateWords = {
  running: { word: "Running", look: "text-working" },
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
function useCommandPorts(session: Session, rows: readonly BackgroundRow[]) {
  const source = useSource();
  const { supported, enabled, connection } = useDiscovery();
  const [ports, setPorts] = useState<readonly SessionPort[]>([]);
  const commands = rows
    .flatMap((row) =>
      row.kind === "entry" && row.entry.kind === "command" && isRunning(row) ? [row.key] : [],
    )
    .join(" ");
  useEffect(() => {
    setPorts([]);
    if (!commands || supported || !enabled || connection === null) return;
    let current = true;
    void source.listPorts(session.id).then((found) => {
      if (current && found.ok) setPorts(found.value);
    });
    return () => {
      current = false;
    };
  }, [source, session.id, commands, connection, supported, enabled]);
  return supported || !enabled ? [] : ports;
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

function TerminalRows({
  session,
  terminals,
  onLeave,
}: {
  session: Session;
  terminals: readonly Terminal[];
  onLeave: () => void;
}) {
  const showBeside = useShowBeside(session);
  if (!terminals.length) return null;
  return (
    <section aria-label="Terminals" className="flex min-w-0 flex-col gap-1 py-1">
      <h3 className="text-small font-medium text-muted">Terminals</h3>
      {terminals.map((terminal) => {
        const working = terminalWorking(terminal);
        const command = terminal.foreground ?? terminal.command?.line ?? terminal.title;
        const state = terminal.state !== "running" ? "Ended" : working ? "Running" : "Ready";
        return (
          <button
            type="button"
            key={terminal.id}
            className="flex min-w-0 items-center gap-2 rounded-row px-1.5 py-1 text-left hover:bg-hover"
            onClick={() => {
              onLeave();
              showBeside(() => showTerminal(terminal.id));
            }}
          >
            <TerminalIcon
              aria-hidden
              className={cx("size-3.5 shrink-0", working ? "text-working" : "text-muted")}
            />
            <span className="min-w-0">
              <span className="block truncate text-ui">
                <Revealed text={terminal.name} />
              </span>{" "}
              <span className="block truncate text-small text-muted">
                {state}
                {command && (
                  <>
                    {" "}
                    · <Revealed text={command} />
                  </>
                )}
              </span>
            </span>
          </button>
        );
      })}
    </section>
  );
}

function BackgroundList({
  session,
  rows,
  terminals,
  stopTask,
  onLeave,
}: {
  session: Session;
  rows: readonly BackgroundRow[];
  terminals: readonly Terminal[];
  stopTask: ReturnType<typeof useSubagentStop>;
  onLeave: () => void;
}) {
  const source = useSource();
  const connection = useConnection();
  const now = useNow();
  const ports = useCommandPorts(session, rows);
  const browse = useOpenAddress(session);
  const beside = useToolsPaneBeside();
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
    const itsSession = row.kind === "task" && sessionOn(source.getState(), row.item.on).session;
    if (row.kind !== "session" && !itsSession && !beside) return;
    return () => {
      onLeave();
      if (row.kind === "session") openSession(source, row.session);
      else if (row.kind === "task") openTask(source, row.item);
      else if (item) showTask(item);
    };
  }

  return (
    <>
      <TerminalRows session={session} terminals={terminals} onLeave={onLeave} />
      {!!rows.length && (
        <ul className="flex min-w-0 flex-col gap-1">
          {rows.map((row) => (
            <Row
              key={row.key}
              row={row}
              now={now}
              ports={ports.flatMap(({ port, background }) =>
                background === row.key ? [port] : [],
              )}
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
      )}
      <ServerList session={session} terminals={session.terminals ?? terminals} onOpened={onLeave} />
    </>
  );
}

export function useBackground(
  session: Session,
  items: readonly TimelineItem[],
  stopTask: ReturnType<typeof useSubagentStop>,
  open: boolean,
  onLeave: () => void,
  records: readonly Terminal[] = session.terminals ?? [],
) {
  const { supported } = useDiscovery();
  const terminals = records.filter((record) => !record.job || record.state !== "running");
  const [kept, setKept] = useState<readonly BackgroundRow[]>([]);
  const children = useDescendants(session);
  const tasks = useMemo(
    () => items.filter((item): item is SubagentItem => item.kind === "subagent"),
    [items],
  );
  useRemoteSubagent(session, tasks);
  const rows = useMemo(
    () => backgroundRows(session.background, children, tasks),
    [session.background, children, tasks],
  );
  const shown = open ? shownRows(kept, rows) : rows.filter(isRunning);
  useEffect(() => {
    setKept((before) => (open ? shownRows(before, rows) : []));
  }, [open, rows]);
  if (session.archivedAt !== null || (!shown.length && !terminals.length && !supported))
    return null;
  return {
    running: shown.filter(isRunning).length + terminals.filter(terminalWorking).length,
    label: terminals.length
      ? supported
        ? "Terminals and servers"
        : "Terminals"
      : supported
        ? "Servers"
        : undefined,
    list: open && (
      <BackgroundList
        session={session}
        terminals={terminals}
        rows={shown}
        stopTask={stopTask}
        onLeave={onLeave}
      />
    ),
  };
}
