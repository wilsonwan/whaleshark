import { useEffect, useRef, useState, type ReactNode } from "react";
import { formatSize } from "../dictation";
import {
  sessionTitle,
  useConnection,
  useSessionReference,
  useSource,
  type ConnectionStatus,
} from "../sessions";
import { Dialog } from "../ui/Dialog";
import { Button } from "../ui/Button";
import {
  branches,
  interval,
  rememberProcesses,
  type Reading,
  type LiveProcess,
} from "./process-history";

const percent = (value?: number) => (value === undefined ? "—" : value + "%");
const size = (value?: number) =>
  value === undefined
    ? "—"
    : value < 1000
      ? value + " B"
      : value < 1000000
        ? Math.round(value / 1000) + " KB"
        : formatSize(value);
const rate = (value?: number) => (value === undefined ? "—" : size(value) + "/s");
const time = (value: number) => new Date(value).toLocaleTimeString();

function Now({ sample }: { sample: Reading }) {
  return (
    <>
      <h4 className="font-medium">Now</h4>
      <p className="text-muted">
        Whaleshark and its work. Totals include available measurements only. Processor use is per
        core. The totals above cover the whole computer.
      </p>
      <dl className="grid grid-cols-3 gap-2">
        {[
          ["Processor", percent(sample.processor)],
          ["Resident memory", size(sample.bytes)],
          ["Processes", sample.rows.length],
          ["Disk reads", rate(sample.readRate)],
          ["Disk writes", rate(sample.writeRate)],
          ["Speed limit", percent(sample.speedLimit)],
        ].map(([label, value]) => (
          <div key={label} className="rounded-md bg-control p-2">
            <dt className="text-muted">{label}</dt>
            <dd className="font-medium">{value}</dd>
          </div>
        ))}
      </dl>
    </>
  );
}

function Owner({ row }: { row: LiveProcess }) {
  const { state } = useSessionReference(row.session);
  const session = state?.sessions.find((item) => item.id === row.session);
  return (
    <span className="block max-w-40 truncate text-muted">
      {session ? sessionTitle(session) : (row.session ?? "Whaleshark")}
    </span>
  );
}

function History({ samples }: { samples: Reading[] }) {
  const [minutes, setMinutes] = useState(15);
  const { bars, ranked } = interval(samples, minutes);
  const end = samples.at(-1)!.at;
  return (
    <>
      <div className="mt-2 flex flex-wrap items-center gap-1">
        <h4 className="mr-auto font-medium">History</h4>
        {[5, 15, 30, 60].map((m) => (
          <button
            key={m}
            type="button"
            aria-pressed={m === minutes}
            onClick={() => setMinutes(m)}
            className="rounded-md px-2 py-1 hover:bg-control aria-pressed:bg-control"
          >
            {m === 60 ? "1 hour" : m + " min"}
          </button>
        ))}
      </div>
      <p className="text-muted">Peak per bar · gaps mean no reading</p>
      {(["processor", "bytes", "disk"] as const).map((metric) => {
        const peak = Math.max(...bars.map((bar) => bar[metric] ?? -1));
        if (peak < 0 && metric === "disk") return null;
        const label =
          metric === "processor" ? "Processor" : metric === "bytes" ? "Memory" : "Disk activity";
        const format = metric === "processor" ? percent : metric === "bytes" ? size : rate;
        return (
          <div key={metric}>
            <div className="flex justify-between">
              <span>{label}</span>
              <span>{peak < 0 ? "—" : format(peak)}</span>
            </div>
            <div
              className="flex h-10 items-end gap-px border-b border-control"
              role="img"
              aria-label={label + " over time"}
            >
              {bars.map((bar, i) => {
                const value = bar[metric];
                const at = end - (59 - i) * minutes * 1000;
                return (
                  <span
                    key={at}
                    title={time(at) + " · " + format(value)}
                    className="flex-1 bg-subtle"
                    style={{
                      height:
                        value === undefined
                          ? 0
                          : Math.max(4, (value * 100) / Math.max(1, peak)) + "%",
                    }}
                  />
                );
              })}
            </div>
          </div>
        );
      })}
      <div className="flex justify-between text-muted">
        <span>{time(end - minutes * 60000)}</span>
        <span>{time(end)}</span>
      </div>
      <div className="max-h-72 overflow-auto">
        <table
          aria-label="Programs by processor time"
          className="w-full whitespace-nowrap text-right [&_td]:py-1 [&_th]:font-normal [&_th]:pl-3"
        >
          <thead>
            <tr>
              <th className="text-left">Program and session</th>
              <th>Processor time</th>
              <th>Current</th>
              <th>Average</th>
              <th>Peak</th>
              <th>Peak memory</th>
            </tr>
          </thead>
          <tbody>
            {ranked.map(({ row, time: cpu, duration, peak, memory, finished }) => (
              <tr key={row.id}>
                <td className="sticky left-0 max-w-44 truncate bg-sheet text-left" title={row.name}>
                  {row.name}
                  {finished && " · Finished"}
                  <Owner row={row} />
                </td>
                <td>{cpu === undefined ? "—" : (cpu / 1000).toFixed(2) + " s"}</td>
                <td>{percent(finished ? undefined : row.processor)}</td>
                <td>
                  {percent(
                    cpu !== undefined && duration ? Math.round((cpu * 100) / duration) : undefined,
                  )}
                </td>
                <td>{percent(peak)}</td>
                <td>{size(memory)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

type Choice = { row: LiveProcess; action: "interrupt" | "force" };
const label = (action: Choice["action"]) => (action === "interrupt" ? "Interrupt" : "Force stop");
function Confirm({
  choice,
  close,
  stop,
  computer,
}: {
  computer: string;
  choice: Choice;
  close: () => void;
  stop: () => void;
}) {
  const { row, action } = choice;
  const cancel = useRef<HTMLButtonElement>(null);
  const connection = useConnection();
  const { state } = useSessionReference(row.session);
  const session = state?.sessions.find((item) => item.id === row.session);
  const machine =
    connection.source === "server"
      ? (connection.machine ?? connection.hostName ?? computer)
      : "Sample";
  return (
    <Dialog
      open
      title={label(action) + " " + row.name + "?"}
      initialFocus={cancel}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <p>
        {row.name} (PID {row.pid}) · {session ? sessionTitle(session) : row.session} · {machine}
      </p>
      <p>
        Interrupt asks the program to finish. Force stop ends it immediately and can lose unfinished
        work.
      </p>
      <div className="flex justify-end gap-2">
        <Button ref={cancel} onClick={close}>
          Cancel
        </Button>
        <Button variant="danger" onClick={stop}>
          {label(action)}
        </Button>
      </div>
    </Dialog>
  );
}

function Running({
  rows,
  choose,
  busy,
  session,
  clear,
}: {
  rows: LiveProcess[];
  choose: (choice: Choice) => void;
  busy: boolean;
  session?: string;
  clear: () => void;
}) {
  const [folded, setFolded] = useState(new Set<string>());
  const { nodes, roots } = branches(session ? rows.filter((row) => row.session === session) : rows);
  function branch(id: string, depth: number): ReactNode {
    const { row, children } = nodes.get(id)!;
    const closed = folded.has(id);
    return (
      <tbody key={id}>
        <tr>
          <td className="sticky left-0 bg-sheet text-left">
            <div style={{ paddingLeft: Math.min(depth, 4) * 8 }} className="max-w-44">
              {children.length > 0 && (
                <button
                  type="button"
                  aria-label={"Toggle " + row.name}
                  aria-expanded={!closed}
                  className="mr-1 px-1"
                  onClick={() => {
                    const next = new Set(folded);
                    if (closed) next.delete(id);
                    else next.add(id);
                    setFolded(next);
                  }}
                >
                  {closed ? "▸" : "▾"}
                </button>
              )}
              <span className="inline-block max-w-32 truncate align-middle" title={row.name}>
                {row.name}
              </span>
              <Owner row={row} />
              {row.stopToken && row.session && (
                <div className="flex flex-wrap gap-2">
                  {(["interrupt", "force"] as const).map((action) => (
                    <button
                      key={action}
                      type="button"
                      disabled={busy}
                      className="py-1 hover:underline disabled:opacity-50"
                      onClick={() => choose({ row, action })}
                    >
                      {label(action)}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </td>
          <td>{row.kind}</td>
          <td>{row.pid}</td>
          <td>{percent(row.processor)}</td>
          <td>{size(row.bytes)}</td>
          <td>{rate(row.readRate)}</td>
          <td>{rate(row.writeRate)}</td>
          <td>{size(row.readBytes)}</td>
          <td>{size(row.writtenBytes)}</td>
        </tr>
      </tbody>
    );
  }
  function tree(id: string, depth: number): ReactNode[] {
    return [
      branch(id, depth),
      ...(folded.has(id) ? [] : nodes.get(id)!.children.flatMap((child) => tree(child, depth + 1))),
    ];
  }
  return (
    <>
      <h4 tabIndex={-1} className="mt-2 font-medium">
        Running processes
      </h4>
      {session && (
        <button type="button" className="self-start underline" onClick={clear}>
          Show all processes
        </button>
      )}
      {roots.length === 0 ? (
        <p>No running processes.</p>
      ) : (
        <div className="overflow-x-auto">
          <table
            aria-label="Running processes"
            className="w-full whitespace-nowrap text-right [&_td]:py-2 [&_td]:pl-3 [&_th]:pl-3 [&_th]:font-normal"
          >
            <thead>
              <tr>
                <th className="text-left">Program and session</th>
                <th>Kind</th>
                <th>PID</th>
                <th>Processor</th>
                <th>Memory</th>
                <th>Reads/s</th>
                <th>Writes/s</th>
                <th>Read</th>
                <th>Written</th>
              </tr>
            </thead>
            {roots.flatMap((id) => tree(id, 0))}
          </table>
        </div>
      )}
    </>
  );
}

export function Processes({
  filter,
  clear,
  machine,
}: {
  machine: string;
  filter?: { session: string };
  clear: () => void;
}) {
  const source = useSource();
  const connection = useConnection();
  const [answer, setAnswer] = useState<{
    connection: ConnectionStatus;
    samples?: Reading[];
    error?: string;
    received?: number;
  }>();
  const [choice, choose] = useState<Choice>();
  const [outcome, report] = useState("");
  const [busy, setBusy] = useState(false);
  const [revision, reload] = useState(0);
  const target = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let active = true;
    let sequence = 0;
    let timer: number | undefined;
    let continuous = false;
    async function read() {
      if (!active || document.hidden) return;
      const request = ++sequence;
      const start = performance.now();
      const result = await source.computerProcesses();
      if (!active || request !== sequence || document.hidden) return;
      if (!result.ok) {
        setAnswer({ connection, error: result.failure.message });
        return;
      }
      setAnswer({
        connection,
        samples: rememberProcesses(connection, result.value, continuous),
        received: Date.now(),
      });
      continuous = true;
      timer = window.setTimeout(() => void read(), Math.max(0, 1000 - (performance.now() - start)));
    }
    function visibility() {
      window.clearTimeout(timer);
      sequence++;
      continuous = false;
      if (!document.hidden) void read();
    }
    document.addEventListener("visibilitychange", visibility);
    void read();
    return () => {
      active = false;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [connection, source, revision]);
  const samples = answer?.connection === connection ? answer.samples : undefined;
  const latest = samples?.at(-1);
  const loaded = !!latest;
  useEffect(() => {
    if (filter && loaded) target.current?.focus();
  }, [filter, loaded]);
  async function stop({ row, action }: Choice) {
    if (busy || !row.session || !row.stopToken || source.getConnection() !== connection) return;
    choose(undefined);
    setBusy(true);
    report("Stopping " + row.name + "…");
    const result = await source.stopProcess({
      session: row.session,
      stopToken: row.stopToken,
      action,
    });
    setBusy(false);
    if (source.getConnection() !== connection) return;
    report(result.ok ? row.name + " stopped." : result.failure.message);
    reload((n) => n + 1);
  }
  return (
    <section className="flex min-w-0 flex-col gap-2 py-3 tabular-nums">
      <h3 className="font-medium">Processes</h3>
      {answer?.connection === connection && answer.error ? (
        <div role="alert">
          {outcome && <p>{outcome}</p>}
          {answer.error}{" "}
          <button type="button" className="underline" onClick={() => reload((n) => n + 1)}>
            Retry
          </button>
        </div>
      ) : !latest ? (
        <p>Reading processes…</p>
      ) : (
        <>
          <p className="text-muted">Last reading {time(answer!.received!)} · — unavailable</p>
          <Now sample={latest} />
          <History samples={samples!} />
          <div className="flex min-w-0 flex-col gap-2" ref={target} tabIndex={-1}>
            {outcome && <p role="status">{outcome}</p>}
            <Running
              rows={latest.rows}
              session={filter?.session}
              clear={clear}
              busy={busy}
              choose={choose}
            />
          </div>
          <p className="text-muted">
            Windows supports viewing processes only. Stopping a program requires Linux.
          </p>
        </>
      )}
      {choice &&
        latest?.rows.some(
          (row) => row.id === choice.row.id && row.stopToken === choice.row.stopToken,
        ) && (
          <Confirm
            computer={machine}
            choice={choice}
            close={() => choose(undefined)}
            stop={() => void stop(choice)}
          />
        )}
    </section>
  );
}
