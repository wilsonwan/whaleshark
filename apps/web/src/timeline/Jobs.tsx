import { Square, Terminal as TerminalIcon } from "lucide-react";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { machineOf } from "../composer/drafts";
import { connectionId } from "../files/context";
import { useConnection, useSource } from "../sessions/data";
import { splitId } from "../sessions/whole-id";
import { useTerminals } from "../terminals/context";
import { terminalList } from "../terminals/list";
import { Revealed } from "../ui/Revealed";
import { formatDuration } from "./tools";

export function Elapsed({ start }: { start: number }) {
  const [now, tick] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => tick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return <span className="shrink-0 tabular-nums">{formatDuration(now - start)}</span>;
}

export function Jobs({ session }: { session: string }) {
  const context = useTerminals();
  const status = useConnection();
  const connection = connectionId(status);
  const machine = machineOf(status);
  const raw = useSource().forMachine ? splitId(session)?.id : session;
  const list = useMemo(() => terminalList(raw ?? "", {}), [raw]);
  useSyncExternalStore(list.subscribe, list.snapshot);
  useEffect(() => {
    if (context && raw && connection !== null)
      return list.connect(context.source(machine, connection, raw));
  }, [context, connection, list, machine, raw]);
  const { records, notice, port } = list.state;
  const jobs = records.filter((t) => t.job && t.state === "running");
  if (!port || !jobs.length) return null;
  return (
    <div className="text-meta text-muted">
      {jobs.map((t) => (
        <div key={t.id} className="flex min-h-7 items-center gap-2">
          <TerminalIcon className="size-3.5 shrink-0" />
          <code className="min-w-0 flex-1 truncate" title={t.job}>
            <Revealed text={t.job!} />
          </code>
          <Elapsed start={t.createdAt} />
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
  );
}
