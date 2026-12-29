import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { currentView, getHistory } from "../history";
import { areThreadsShown } from "../layout";
import { leaveThread, type Session, wantThreadFocus } from "../sessions";
import { ownId } from "./move-in/move-in";
import {
  act,
  type ActPlace,
  around,
  isListShown,
  isOpen,
  isUnmoved,
  nameOf,
  openPage,
  settle,
  tell,
  undo,
  whenKnown,
} from "./thread-acts";
import {
  hasLeft,
  isArchivedProject,
  rowsOf,
  sessionOf,
  type ThreadDesk,
  type ThreadNotice,
  useOnStore,
  useThreadOf,
} from "./thread-desk";

let onPage: { desk: ThreadDesk; session: string } | undefined;
const listeners = new Set<() => void>();

function showOnPage(next: typeof onPage) {
  onPage = next;
  for (const listener of listeners) listener();
  if (!next) return;
  const stop = next.desk.subscribe(() => {
    const { notice, troubles } = next.desk.read();
    if (notice?.kind === "left" && notice.session === next.session) return;
    if (troubles.length && !notice) return;
    stop();
    if (onPage === next) showOnPage(undefined);
  });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The desk of the project that a session left on its page, for the notice there. */
export const useDeskLeftBy = (session: string) => {
  const read = () => (onPage?.session === session ? onPage.desk : undefined);
  return useSyncExternalStore(subscribe, read, read);
};

type LeftNotice = Extract<ThreadNotice, { kind: "left" }>;

/** Whether threads can be taken out of the project here, now or once its computer is there again. */
const canTakeOut = (desk: ThreadDesk) =>
  desk.store.snapshot().movesSessions && !isArchivedProject(desk);

const stays = (origin: string) =>
  origin === "moved" ? undefined : "It began in this project and stays in it.";
const unavailable = "Could not check how this thread began.";

/** The directory can omit older resolved threads. Read their origin while the menu is open. */
export function useTakeOut(desk: ThreadDesk, id: string) {
  const session = useThreadOf(desk, id).thread?.session;
  const visible = useOnStore(desk, canTakeOut);
  const listed = useOnStore(desk, ({ store }) => store.snapshot().threads.get(id));
  const connection = useOnStore(desk, ({ store }) => store.snapshot().connection);
  const request = useMemo(
    () =>
      visible && session && !listed && connection !== undefined
        ? { desk, id, session, connection }
        : undefined,
    [visible, session, listed, connection, desk, id],
  );
  const [answer, setAnswer] = useState<{ request: typeof request; refusal: string | undefined }>();
  useEffect(() => {
    if (!request) return;
    const { desk, id, session } = request;
    let closed = false;
    async function read() {
      let before: number | undefined;
      while (!closed) {
        const page = await desk.store.call("missions.threads", { id: desk.mission, before });
        const row = page.threads.find((one) => one.id === id && one.mission === desk.mission);
        if (row) return row.session === session ? stays(row.origin) : unavailable;
        if (page.next === null || (before !== undefined && page.next >= before)) break;
        before = page.next;
      }
      return unavailable;
    }
    const show = (refusal: string | undefined) => {
      if (!closed) setAnswer({ request, refusal });
    };
    void read().then(show, (problem: unknown) =>
      show(problem instanceof Error ? problem.message : unavailable),
    );
    return () => {
      closed = true;
    };
  }, [request]);
  if (!visible) return undefined;
  const found = answer?.request === request ? answer : undefined;
  return {
    disabled: connection === undefined || !session || (!listed && !found),
    refusal: listed ? stays(listed.origin) : found?.refusal,
  };
}

/**
 * Takes a thread out of the project without asking. Its session is one of the person's own then.
 * `from` is what has the focus, or gets it back from the menu.
 */
export async function takeOut(desk: ThreadDesk, id: string, at: ActPlace, from: Element | null) {
  const { store, mission, project } = desk;
  const title = nameOf(desk, id);
  const session = sessionOf(desk, id);
  if (!session || desk.read().busy.has(id)) return;
  const next = around(
    rowsOf(desk).map((row) => row.id),
    id,
  );
  if (at !== "page") {
    desk.leaving.set(id, next);
    desk.change({ keepSearch: true });
  }
  const isDone = settle(
    desk,
    title,
    await act(desk, id, async () => {
      await store.call("missions.takeOut", { id: mission, thread: id });
      if (at === "open" && isUnmoved(from)) {
        if (isOpen(desk, id)) leaveThread(next);
        else if (isListShown(desk))
          wantThreadFocus({ project, thread: id, on: "list", from, next });
      }
      await whenKnown(desk, () => hasLeft(desk, session.id) && !desk.board.thread(id));
    }),
  );
  if (!isDone) {
    desk.leaving.delete(id);
    return;
  }
  const left = { kind: "left", thread: id, title, session: session.id } as const;
  tell(desk, left, at === "page");
  if (at === "page") showOnPage({ desk, session: session.id });
}

async function moveBack(desk: ThreadDesk, { title, thread, session: id }: LeftNotice) {
  const { store, board, mission, machine, project } = desk;
  const from = document.activeElement;
  let back = thread;
  desk.leaving.delete(thread);
  const result = await act(desk, thread, async () => {
    const session: Pick<Session, "id" | "machine"> = { id, machine };
    ({ thread: back } = await store.call("missions.addSession", {
      id: mission,
      session: ownId(session),
    }));
    await whenKnown(desk, () => !!board.thread(back));
  });
  if (!settle(desk, title, result) || !isUnmoved(from)) return;
  const view = currentView(getHistory());
  if (isListShown(desk)) wantThreadFocus({ project, thread: back, on: "list", from });
  else if (view.kind === "mission" && view.thread !== undefined && areThreadsShown(project))
    wantThreadFocus({ project, thread: view.thread, on: "box", from });
}

export const takeBack = (desk: ThreadDesk, notice: ThreadNotice) =>
  notice.kind === "left" ? moveBack(desk, notice) : undo(desk, notice);

export const openLeft = (desk: ThreadDesk, { session }: LeftNotice) => openPage(desk, session);
