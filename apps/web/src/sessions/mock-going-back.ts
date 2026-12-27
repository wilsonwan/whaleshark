import { errorCode } from "@whaleshark/protocol";
import type { TimelineItem } from "../timeline";
import type { SessionSource } from "./data";
import type { Session } from "./model";
import { failed, ok, type Outcome } from "./project-actions";

type GoingBack = Pick<SessionSource, "sessionPoints" | "goBack" | "undoGoBack" | "copySession"> & {
  /** Takes a message and all after it out for good, for one that takes its place. */
  replace: (session: string, item: string) => Promise<Outcome<void>>;
  /** What left cannot come back any more. */
  settle: (session: string) => void;
};

interface Left {
  items: readonly TimelineItem[];
  state: Session["state"];
}

/** Going back in the mock source, which has no files. */
export function mockGoingBack({
  find,
  publish,
  items,
  setItems,
  stop,
}: {
  find: (id: string) => Session | undefined;
  publish: (session: Session) => void;
  items: (session: string) => readonly TimelineItem[];
  setItems: (session: string, items: readonly TimelineItem[]) => void;
  stop: (session: string) => Promise<unknown>;
}): GoingBack {
  const left = new Map<string, Left>();
  let copies = 0;
  const notHere = () =>
    failed<never>("The session cannot go back to this message.", errorCode.notAllowed);
  const boundary = (session: string) =>
    items(session).findLastIndex(
      (item) => item.kind === "agent-switch" || item.kind === "session-move",
    );
  const place = (session: string, item: string) =>
    items(session).findIndex(
      ({ id, kind }, index) => id === item && kind === "user" && index > boundary(session),
    );
  const settle = (id: string) => {
    left.delete(id);
    const { wentBack, ...session } = find(id) ?? {};
    if (wentBack) publish(session as Session);
  };
  async function cut(id: string, item: string) {
    if (place(id, item) === -1 || !find(id)) return false;
    await stop(id);
    const all = items(id);
    const at = place(id, item);
    const before = left.get(id);
    const session = find(id)!;
    left.set(id, {
      items: before?.items ?? all,
      state: before?.state ?? session.state,
    });
    setItems(id, all.slice(0, at));
    const { request: _request, line: _line, ...rest } = session;
    publish({ ...rest, state: at ? "done" : "idle", wentBack: { files: false } } as Session);
    return true;
  }
  return {
    settle,
    sessionPoints: (session) =>
      Promise.resolve(
        ok(
          find(session)?.archivedAt === null
            ? items(session)
                .slice(boundary(session) + 1)
                .flatMap((item) =>
                  item.kind === "user" && !item.from && !item.automatic
                    ? [{ item: item.id, edit: true, goBack: "files", copy: true }]
                    : [],
                )
            : [],
        ),
      ),
    goBack: async (session, item) => ((await cut(session, item)) ? ok(undefined) : notHere()),
    replace: async (session, item) => {
      if (!(await cut(session, item))) return notHere();
      settle(session);
      return ok(undefined);
    },
    undoGoBack: (id) => {
      const held = left.get(id);
      const session = find(id);
      if (!held || !session) return Promise.resolve(notHere());
      setItems(id, held.items);
      left.delete(id);
      const { wentBack: _wentBack, ...rest } = session;
      publish({ ...rest, state: held.state } as Session);
      return Promise.resolve(ok(undefined));
    },
    copySession: (from, item) => {
      const session = find(from);
      const at = place(from, item);
      if (!session || at === -1) return Promise.resolve(notHere());
      const all = items(from);
      const next = all.findIndex(({ kind }, index) => index > at && kind === "user");
      const id = `${from}-copy-${++copies}`;
      const history = next === -1 ? all : all.slice(0, next);
      setItems(
        id,
        history.map((entry) =>
          entry.kind === "subagent" && entry.status === "running"
            ? { ...entry, status: "stopped" }
            : entry,
        ),
      );
      const { request: _request, line: _line, wentBack: _wentBack, ...rest } = session;
      const now = Date.now();
      publish({
        ...rest,
        id,
        title: `Copy of ${session.title}`,
        state: "done",
        unread: false,
        pinnedAt: null,
        created: now,
        lastActivity: now,
      } as Session);
      return Promise.resolve(ok(id));
    },
  };
}
