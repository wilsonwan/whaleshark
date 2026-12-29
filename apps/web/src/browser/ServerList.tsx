import { Square } from "lucide-react";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { sessionServersFeature, type SessionPort, type Terminal } from "@whaleshark/protocol";
import { plainText } from "../git/paths";
import {
  connectionId,
  hasFeature,
  useConnection,
  useFromSource,
  useSource,
  type Session,
} from "../sessions";
import { Button } from "../ui/Button";
import { Revealed } from "../ui/Revealed";
import { useOpenAddress } from "./open-port";
import { serverList } from "./server-list";

export function useDiscovery() {
  const connection = useConnection();
  const enabled = useFromSource((state) => state?.settings?.discoverSessionPorts !== false);
  return {
    supported: connection.source === "server" && hasFeature(connection, sessionServersFeature),
    connection: connectionId(connection),
    enabled,
  };
}

function origin(row: SessionPort, terminals?: readonly Terminal[]) {
  const name =
    row.source === "terminal"
      ? (terminals?.find(({ id }) => id === row.terminal)?.name ?? "Terminal")
      : row.source === "agent"
        ? "Agent"
        : "In the session folder";
  return row.program ? `${plainText(name)} · ${plainText(row.program)}` : plainText(name);
}

function Listening({
  session,
  connection,
  terminals,
  onOpened,
}: {
  session: Session;
  connection: number;
  terminals?: readonly Terminal[];
  onOpened?: () => void;
}) {
  const source = useSource();
  const list = useMemo(
    () => serverList(source, session.id, connection),
    [source, session.id, connection],
  );
  const { ports, stopping, failure, problem } = useSyncExternalStore(list.subscribe, list.snapshot);
  const browse = useOpenAddress(session);
  const forwarding = useFromSource((state) => state?.settings?.allowPortForwardStreams !== false);
  const opening = useRef<AbortController | null>(null);
  const [openFailed, setOpenFailed] = useState<number>();
  useEffect(() => () => opening.current?.abort(), [list]);

  async function open(port: number) {
    if (!browse) return;
    opening.current?.abort();
    const controller = new AbortController();
    opening.current = controller;
    setOpenFailed(undefined);
    const opened = await browse(port, controller.signal);
    if (controller.signal.aborted) return;
    if (opened) onOpened?.();
    else setOpenFailed(port);
  }

  return (
    <>
      {problem ? (
        <div className="flex items-center gap-2 text-small">
          <span role="alert" className="text-error">
            {problem}
          </span>
          <Button size="small" variant="quiet" onClick={list.retry}>
            Retry
          </Button>
        </div>
      ) : !ports ? (
        <p role="status" className="text-small text-muted">
          Looking for local servers…
        </p>
      ) : ports.length === 0 ? (
        <p className="text-small text-muted">Pages will appear here when a server starts.</p>
      ) : (
        <>
          {!browse && !forwarding && (
            <p className="text-small text-muted">Port forwarding is off.</p>
          )}
          <ul className="flex min-w-0 flex-col gap-0.5">
            {ports.map((row) => {
              const { port, stopToken } = row;
              const address = `localhost:${port}`;
              const pending = stopping === port;
              return (
                <li
                  key={port}
                  className="group/server flex min-w-0 flex-col rounded-row hover:bg-hover focus-within:bg-hover"
                >
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      aria-label={address}
                      className="min-w-0 flex-1 rounded-row px-1.5 py-1 text-left enabled:hover:text-accent"
                      disabled={!browse || pending}
                      onClick={() => void open(port)}
                    >
                      <span className="block text-ui tabular-nums">{address}</span>
                      <span className="block truncate text-small text-muted">
                        <Revealed text={origin(row, terminals)} />
                      </span>
                    </button>
                    {row.source && stopToken && (
                      <button
                        type="button"
                        aria-label={`${pending ? "Stopping…" : "Stop"} ${address}`}
                        disabled={stopping !== undefined}
                        className={
                          "me-1 flex min-h-7 min-w-7 shrink-0 items-center justify-center gap-1 rounded-row px-1.5 text-small text-error enabled:hover:bg-hover " +
                          (pending || failure?.port === port
                            ? ""
                            : "opacity-0 group-hover/server:opacity-100 group-focus-within/server:opacity-100 focus-visible:opacity-100")
                        }
                        onClick={() => void list.stop(row)}
                      >
                        <Square aria-hidden className="size-3 fill-current" />
                        {pending && <span role="status">Stopping…</span>}
                      </button>
                    )}
                  </div>
                  {openFailed === port && (
                    <p role="alert" className="px-1.5 text-small text-error">
                      Could not open the page.
                    </p>
                  )}
                  {failure?.port === port && (
                    <p role="alert" className="px-1.5 text-small text-error">
                      <Revealed text={failure.message} />
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
      {failure && !ports?.some(({ port }) => port === failure.port) && (
        <p role="alert" className="text-small text-error">
          localhost:{failure.port} · <Revealed text={failure.message} />
        </p>
      )}
    </>
  );
}

export function ServerList({
  session,
  onOpened,
  terminals = session.terminals,
}: {
  session: Session;
  terminals?: readonly Terminal[];
  onOpened?: () => void;
}) {
  const { supported, enabled, connection } = useDiscovery();
  if (!supported || session.archivedAt !== null) return null;
  return (
    <section aria-label="Servers" className="flex min-w-0 flex-col gap-1 py-1">
      <h3 className="text-small font-medium text-muted">Servers</h3>
      {!enabled ? (
        <p className="text-small text-muted">Find local servers is off.</p>
      ) : connection === null ? (
        <p className="text-small text-muted">Waiting for connection</p>
      ) : (
        <Listening
          key={JSON.stringify([session.id, connection])}
          session={session}
          connection={connection}
          terminals={terminals}
          onOpened={onOpened}
        />
      )}
    </section>
  );
}
