import { sessionServersFeature, type Terminal } from "@whaleshark/protocol";
import type { DesktopServer, ServerEventMessage } from "../desktop/server";
import { connectionId } from "./connection-id";
import type { ConnectionStatus } from "./data";
import { hasFeature } from "./ready";

export function terminalWorking(record: Terminal) {
  return record.state === "running" && !!(record.foreground || record.command);
}

/** One terminal subscription for all the session rows of a connected computer. */
export function terminalActivity(server: DesktopServer, changed: (sessions: Set<string>) => void) {
  let connection: number | null = null;
  let records = new Map<string, Terminal>();
  let pending: Set<string> | undefined;

  function replace(id: string, next: Terminal | null, touched: Set<string>) {
    const previous = records.get(id)?.target.session;
    if (previous) touched.add(previous);
    if (next?.target.session) {
      records.set(id, next);
      touched.add(next.target.session);
    } else records.delete(id);
  }

  function sync(status: ConnectionStatus) {
    const on = hasFeature(status, sessionServersFeature) ? connectionId(status) : null;
    if (connection === on) return;
    connection = on;
    pending = undefined;
    const previous = new Set(sessions());
    records = new Map();
    if (previous.size) changed(previous);
    if (on === null) return;
    const changes = new Set<string>();
    pending = changes;
    void server.request("terminals.list", { watch: true }, { connection: on }).then((reply) => {
      if (changes !== pending) return;
      pending = undefined;
      if (reply.outcome !== "result" || reply.connection !== on) return;
      const touched = new Set<string>();
      for (const terminal of reply.result.terminals)
        if (!changes.has(terminal.id)) replace(terminal.id, terminal, touched);
      if (touched.size) changed(touched);
    });
  }

  function sessions() {
    return [...records.values()].flatMap((record) => record.target.session ?? []);
  }

  function event(message: ServerEventMessage) {
    if (message.kind !== "event" || message.connection !== connection) return;
    if (message.name !== "terminals.removed" && message.name !== "terminals.changed") return;
    const terminal = message.data.terminal;
    const id = typeof terminal === "string" ? terminal : terminal.id;
    const next = typeof terminal === "string" ? null : terminal;
    pending?.add(id);
    const touched = new Set<string>();
    replace(id, next, touched);
    if (touched.size) changed(touched);
  }

  function forSession(session: string) {
    const list = [...records.values()].filter((record) => record.target.session === session);
    return list.length ? list : undefined;
  }

  return { sync, event, forSession };
}
