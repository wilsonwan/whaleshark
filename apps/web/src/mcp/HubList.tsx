import { useState, useEffect, type ReactNode } from "react";
import { useHubNow } from "../hub";
import { inSentence } from "../machines";
import { useSourceState, useSource, SourceProvider, type SourceMachine } from "../sessions";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { online } from "./place";
import { moveServer } from "./ToHub";
import type { McpServer } from "@whaleshark/protocol";

type Move = { computer: SourceMachine; server: McpServer };

export function HubList({ render }: { render: (row: SourceMachine, local: boolean) => ReactNode }) {
  const now = useHubNow()!;
  const source = useSource();
  const rows = useSourceState()?.machines ?? [];
  const [review, setReview] = useState<Move[]>();
  const [busy, setBusy] = useState(false);
  const [message, report] = useState("");
  const used = now.used!;
  const hub = rows.find((row) => row.serverId === used);
  const name = inSentence(hub?.name ?? now.hub.nameOf(used) ?? "the hub");
  const state = now.picture.states.get(used);
  const connected = hub && online(hub) && state;
  const ready = connected && now.picture.withMcp.has(used) && state.mcp;
  const directory = hub?.mcp;
  const [last, remember] = useState<string[]>([]);
  useEffect(() => {
    if (directory) remember(directory.servers.map((server) => server.name));
  }, [directory]);
  const other = rows.filter((row) => row !== hub && online(row));
  const local = rows.flatMap((computer) => {
    const id = computer.serverId;
    const own = id && now.picture.states.get(id);
    const servers =
      computer.mcp?.servers.filter(
        (server) => computer !== hub || (ready && !ready.some((one) => one.server === server.id)),
      ) ?? [];
    return servers.map((server) => ({
      computer,
      server,
      movable:
        ready &&
        online(computer) &&
        id &&
        own &&
        own.hub === used &&
        now.picture.withMcp.has(id) &&
        !own.mcpHere?.moved.some((one) => one.server === server.id),
    }));
  });
  const moves = local.filter((one) => one.movable);
  function page(row: SourceMachine, single: boolean) {
    return (
      <SourceProvider key={row.id + String(single)} source={source.forMachine?.(row.id) ?? source}>
        {render(row, single)}
      </SourceProvider>
    );
  }
  async function moveAll(items: Move[]) {
    setBusy(true);
    report("");
    for (const { computer, server } of items) {
      const { error, heard } = await moveServer(
        now.hub.changeMcp,
        used,
        computer.serverId!,
        server,
        server.name,
        null,
      );
      if (error !== undefined) {
        report(`${server.name} on ${computer.name}. ${error}`);
        break;
      }
      if (!heard) {
        report(
          `Added on ${name}, but ${computer.name} did not hear of it. Switch ${server.name} off there yourself.`,
        );
        break;
      }
    }
    setBusy(false);
    setReview(undefined);
  }
  return (
    <>
      {ready ? (
        <>
          <p>They run on {name}, for all your computers.</p>
          {page(hub, false)}
          <details className="text-small text-muted">
            <summary className="cursor-pointer">How this works</summary>
            <p>
              For a server that needs files on one computer, open More when adding it. Moving a
              server leaves the original in place until its copy works.
            </p>
          </details>
        </>
      ) : (
        <>
          <p role="status">
            {connected
              ? `The server on ${name} is too old to run MCP servers on the hub.`
              : `This app is not connected to ${name}, which is the hub. Showing the last known servers.`}
          </p>
          {connected ? page(hub, true) : last.map((server) => <p key={server}>{server}</p>)}
        </>
      )}
      {message && <p role="alert">{message}</p>}
      {local.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3>Only on one computer</h3>
          {!!moves.length && (
            <Button disabled={busy} onClick={() => setReview(moves)}>
              Move all to the hub
            </Button>
          )}
        </div>
      )}
      {ready && local.some((one) => one.computer === hub) && page(hub, true)}
      {other.map((row) => page(row, true))}
      {local
        .filter((one) => !online(one.computer))
        .map(({ computer, server }) => (
          <p key={computer.id + server.id}>
            {server.name} · {computer.name} (offline)
          </p>
        ))}
      {review && (
        <Dialog
          open
          title={`Move to ${name}?`}
          onOpenChange={(open) => {
            if (!open && !busy) setReview(undefined);
          }}
          footer={
            <>
              <Button disabled={busy} onClick={() => setReview(undefined)}>
                Cancel
              </Button>
              <Button
                variant="primary"
                disabled={
                  busy ||
                  !review.every((item) =>
                    moves.some(
                      (one) =>
                        one.computer.id === item.computer.id && one.server.id === item.server.id,
                    ),
                  )
                }
                onClick={() => void moveAll(review)}
              >
                Move
              </Button>
            </>
          }
        >
          <p>
            Every computer can use these servers. Programs run with your account on {name}. Enter
            keys and sign in again for copies. Folder and agent choices stay behind. Each original
            stays on until its copy works.
          </p>
          {review.map(({ computer, server }) => (
            <p key={computer.id + server.id}>
              {server.name} · {computer.name}
            </p>
          ))}
        </Dialog>
      )}
    </>
  );
}
