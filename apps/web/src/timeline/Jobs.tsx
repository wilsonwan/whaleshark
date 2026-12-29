import { Square, Terminal as TerminalIcon } from "lucide-react";
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { machineOf } from "../composer/drafts";
import {
  connectionId,
  type ConnectionStatus,
  type Session,
  useConnection,
  useShowBeside,
  useSource,
  splitId,
} from "../sessions";
import { showTerminal, useTerminals, terminalList } from "../terminals";
import { Revealed } from "../ui/Revealed";
import { formatDuration, longStepMs } from "./tools";

/** How far the clock of the server is ahead of this computer's, in milliseconds. */
export const ClockAhead = createContext(0);

export const clockAhead = (status: ConnectionStatus) =>
  status.source === "server" && status.state.state === "connected"
    ? (status.state.clockAhead ?? 0)
    : 0;

/**
  How long something has gone on, by the clock of the server. `start` and `step` are in milliseconds
  since the epoch. The time of the `step` takes over once it is long, and without a `start` nothing
  shows before that.
*/
export function Elapsed({ start, step }: { start?: number; step?: number }) {
  const ahead = useContext(ClockAhead);
  const [here, tick] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => tick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const now = here + ahead;
  const from = step !== undefined && now - step >= longStepMs ? step : start;
  if (from === undefined) return null;
  return <span className="shrink-0 tabular-nums">{formatDuration(now - from)}</span>;
}

export function useJobs(session: Session, leave: () => void) {
  const context = useTerminals();
  const showBeside = useShowBeside(session);
  const status = useConnection();
  const connection = connectionId(status);
  const machine = machineOf(status);
  const raw = useSource().forMachine ? splitId(session.id)?.id : session.id;
  const list = useMemo(() => terminalList(raw ?? "", {}), [raw]);
  useSyncExternalStore(list.subscribe, list.snapshot);
  useEffect(() => {
    if (context && raw && connection !== null)
      return list.connect(context.source(machine, connection, raw));
  }, [context, connection, list, machine, raw]);
  const { records, notice, port } = list.state;
  const jobs = records.filter((t) => t.job && t.state === "running");
  if (!port || !records.length) return null;
  return {
    records,
    count: jobs.length,
    list: !!jobs.length && (
      <div className="text-meta text-muted">
        {jobs.map((t) => (
          <div key={t.id} className="flex min-h-7 items-center gap-2">
            <TerminalIcon className="size-3.5 shrink-0" />
            <button
              type="button"
              className="min-w-0 flex-1 truncate rounded-row text-left hover:bg-hover"
              onClick={() => {
                leave();
                showBeside(() => showTerminal(t.id));
              }}
            >
              <Revealed text={t.name} /> ·{" "}
              <code title={t.job}>
                <Revealed text={t.job!} />
              </code>
              {t.foreground && (
                <>
                  {" "}
                  · <Revealed text={t.foreground} />
                </>
              )}
            </button>
            <ClockAhead value={clockAhead(status)}>
              <Elapsed start={t.createdAt} />
            </ClockAhead>
            <button
              type="button"
              className="flex items-center gap-1 rounded-mark px-1.5 py-1 hover:bg-hover hover:text-error"
              aria-label={"Stop " + t.job}
              onClick={() => void list.close(t, true)}
            >
              <Square className="size-3" />
              Stop
            </button>
          </div>
        ))}
        {notice && (
          <p role="alert" className="text-error">
            <Revealed text={notice.message} />
          </p>
        )}
      </div>
    ),
  };
}
