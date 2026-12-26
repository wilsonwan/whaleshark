import type { SessionSource } from "../sessions";
import type { DesktopBrowser, Row, Target, View } from "./desktop";

export function sampleBrowser(source: SessionSource) {
  type SampleView = View & { sharedAgent?: string; sharedMode?: string | null };
  const views = new Map<string, SampleView>();
  const watchers = new Set<(view: View) => void>();
  const key = ({ machine, session }: Target) => machine + "/" + session;
  function publish(view: SampleView) {
    if (view.state === "empty") views.delete(key(view));
    else views.set(key(view), view);
    for (const notify of watchers) notify(view);
  }
  const records = new Map<string, Row[]>();
  const listeners = new Set<(revision: number) => void>();
  let revision = 1;
  const change = () => {
    revision++;
    for (const listener of listeners) listener(revision);
  };
  const browser: DesktopBrowser = {
    pane: {
      watch(target, _bindings, listener) {
        const receive = (view: View) => {
          if (key(target) === key(view) && view.route === target.route) listener(view);
        };
        watchers.add(receive);
        const view = views.get(key(target));
        if (view) receive(view);
        return () => watchers.delete(receive);
      },
      async load(target, connection, text) {
        const port = Number(text);
        if (connection !== 1 || !/^[0-9]{1,5}$/.test(text) || !port || port > 65535) return false;
        publish({
          ...target,
          view: ++revision,
          load: revision,
          state: "loaded",
          address: "http://127.0.0.1:" + port + "/",
          title: "Sample dev server",
          back: false,
          forward: false,
        });
        return true;
      },
      share(view, agent, actions) {
        if (views.get(key(view)) === view)
          publish({
            ...view,
            actions: agent && actions ? true : undefined,
            sharedMode: source.getState()?.sessions.find((s) => s.id === key(view))?.mode,
            sharedAgent: agent ?? undefined,
            sharing: agent === null ? "stopped" : "shared",
          });
      },
      control(view, action) {
        if (action === "dismiss" && views.get(key(view)) === view)
          publish({ ...view, state: "empty", address: "", title: "", sharing: undefined });
      },
      closeTab() {},
      preview() {},
      place() {},
    },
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
    for (const session of sessions) {
      const view = views.get(session.id);
      if (
        view?.sharedAgent &&
        (view.sharedAgent !== session.agent || (view.actions && view.sharedMode !== session.mode))
      )
        browser.pane?.share(view, null);
    }
    for (const id of [
      ...removedSessions,
      ...sessions.filter((s) => s.archivedAt !== null).map((s) => s.id),
    ]) {
      const view = views.get(id);
      if (view) browser.pane?.control(view, "dismiss");
      if (records.delete(id)) change();
    }
  });
  return browser;
}
