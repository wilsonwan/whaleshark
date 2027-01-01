import { useState } from "react";
import { ChevronRight } from "lucide-react";
import { computerProcessesFeature, type ComputerUse } from "@whaleshark/protocol";
import { Processes } from "./Processes";
import { formatSize } from "../dictation";
import { useComputerReading, warningWords } from "../machines";
import {
  connectionId,
  hasFeature,
  ready,
  useConnection,
  openSession,
  sessionTitle,
  useSessionReference,
  useSource,
  SourceProvider,
} from "../sessions";

function SessionName({ id }: { id: string }) {
  const { source, state } = useSessionReference(id);
  const session = state?.sessions.find((item) => item.id === id);
  if (!session || !source) return <span className="text-left text-muted">…</span>;
  const title = sessionTitle(session);
  return (
    <button
      type="button"
      title={title}
      className="flex min-w-0 items-center gap-1 text-left hover:underline"
      onClick={() => openSession(source, session)}
    >
      <span className="truncate">{title}</span>
      <ChevronRight aria-hidden className="size-3.5 shrink-0 text-muted" />
    </button>
  );
}

export function Reading({
  reading,
  show,
}: {
  reading: ComputerUse;
  show?: (session: string) => void;
}) {
  const { processor, memory, disk, sessions, other } = reading;
  const warning = warningWords(reading);
  const measures = [
    ["Processor", processor],
    ["Memory", memory],
    ["Disk", disk],
  ] as const;
  const rows = [
    ...sessions,
    ...(other.processor !== undefined || other.bytes !== undefined
      ? [{ ...other, session: "" }]
      : []),
  ];
  const showProcessor = rows.some((row) => row.processor !== undefined);
  const showMemory = rows.some((row) => row.bytes !== undefined);
  if (!rows.length && measures.every(([, value]) => value === undefined)) return null;
  return (
    <section className="flex flex-col gap-2 py-2 tabular-nums">
      <h3 className="font-medium">In use now</h3>
      {warning && <p className="text-appr-badge-fg">{warning}</p>}
      {measures.map(([name, value]) =>
        value === undefined ? null : (
          <div key={name} className="grid grid-cols-[5rem_1fr_3rem] items-center gap-3 text-muted">
            <span>{name}</span>
            <span className="h-1 overflow-hidden rounded-full bg-control">
              <span
                className="block h-full rounded-full bg-subtle"
                style={{ width: value + "%" }}
              />
            </span>
            <span className="text-right">{value}%</span>
          </div>
        ),
      )}
      {rows.length > 0 && (
        <table className="mt-1 w-full table-fixed text-right">
          <thead className="text-muted">
            <tr>
              <th className="text-left font-normal">Session</th>
              {showProcessor && <th className="w-20 font-normal">Processor</th>}
              {showMemory && <th className="w-20 font-normal">Memory</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.session}>
                <td className="py-1 text-left [&>button]:max-w-full">
                  {row.session ? (
                    <>
                      <SessionName id={row.session} />
                      {show && (
                        <button
                          type="button"
                          className="text-muted hover:underline"
                          onClick={() => show(row.session)}
                        >
                          View processes
                        </button>
                      )}
                    </>
                  ) : (
                    <span className="text-muted">Everything else</span>
                  )}
                </td>
                {showProcessor && <td>{row.processor !== undefined && row.processor + "%"}</td>}
                {showMemory && <td>{row.bytes !== undefined && formatSize(row.bytes)}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

function Monitor({ machine }: { machine: string }) {
  const [filter, setFilter] = useState<{ session: string }>();
  const reading = useComputerReading(true);
  const connection = useConnection();
  const processes = ready(connection) && hasFeature(connection, computerProcessesFeature);
  return (
    <>
      {reading && (
        <Reading
          reading={reading}
          show={processes ? (session) => setFilter({ session }) : undefined}
        />
      )}
      {processes && (
        <Processes
          key={connectionId(connection)}
          machine={machine}
          filter={filter}
          clear={() => setFilter(undefined)}
        />
      )}
    </>
  );
}

export function InUseNow({ machine }: { machine: string }) {
  const source = useSource();
  return (
    <SourceProvider source={source.forMachine?.(machine) ?? source}>
      <Monitor key={machine} machine={machine} />
    </SourceProvider>
  );
}
