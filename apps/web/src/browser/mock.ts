import type { SessionSource } from "../sessions/data";
import type { DesktopBrowser, Row } from "./desktop";

export function sampleBrowser(source: SessionSource) {
  const records = new Map<string, Row[]>();
  const listeners = new Set<(revision: number) => void>();
  let revision = 1;
  const change = () => {
    revision++;
    for (const listener of listeners) listener(revision);
  };
  const browser: DesktopBrowser = {
    async list(target) {
      const rows = records.get(target.machine + "/" + target.session) ?? [];
      const owner = source.getState()?.machines.find((m) => m.id === target.machine);
      if (!owner) return;
      return {
        ...target,
        name: owner.name,
        revision,
        connection: 1,
        reason: null,
        limit: rows.length >= 8 ? "session" : null,
        windows: false,
        rows: [...rows],
      };
    },
    async act({ machine, session: raw }, action) {
      const session = machine + "/" + raw;
      const rows = records.get(session) ?? [];
      if (action.action === "create") {
        const duplicate = rows.find((r) => r.remote === action.remote);
        if (duplicate) return duplicate.id;
        if (rows.length >= 8) return;
        const id = revision;
        records.set(session, [
          ...rows,
          {
            id,
            remote: action.remote,
            local: action.remote < 1024 ? 50000 + id : action.remote,
            state: "open",
            generation: id,
            reason: null,
          },
        ]);
        change();
        return id;
      }
      const row = rows.find((r) => r.id === action.id);
      if (!row) return;
      if (action.action === "close") {
        records.set(
          session,
          rows.filter((r) => r !== row),
        );
        change();
      }
      return row.id;
    },
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  source.subscribe(({ sessions, removedSessions }) => {
    for (const id of [
      ...removedSessions,
      ...sessions.filter((s) => s.archivedAt !== null).map((s) => s.id),
    ]) {
      if (records.delete(id)) change();
    }
  });
  return browser;
}
