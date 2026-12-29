import { useSyncExternalStore } from "react";
import { focusComposer } from "../composer";
import { currentView, getHistory } from "../history";
import { areThreadsShown } from "../layout";
import { coordinatorOf, leaveThread, type Session, wantThreadFocus } from "../sessions";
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
} from "./thread-desk";

/** The session whose page is open and that left its project there. */
let onPage: { desk: ThreadDesk; session: string } | undefined;
const listeners = new Set<() => void>();

function showOnPage(next: typeof onPage) {
  onPage = next;
  for (const listener of listeners) listener();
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
export const canTakeOut = (desk: ThreadDesk) =>
  desk.store.snapshot().movesSessions && !isArchivedProject(desk);

/** Whether the person moved the thread in. Only such a thread can leave. */
export const wasMovedIn = ({ store }: ThreadDesk, id: string) =>
  store.snapshot().threads.get(id)?.origin === "moved";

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
  desk.leaving.set(id, next);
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
  if (at === "page") showOnPage({ desk, session: session.id });
  tell(desk, left, at === "page");
  if (document.activeElement === document.body && !desk.board.threads().length) toChat(desk);
}

/** The list has nothing left that could take the focus. */
function toChat({ source, machine, mission }: ThreadDesk) {
  const chat = coordinatorOf(source, { kind: "mission", machine, id: mission });
  if (chat) focusComposer(chat);
}

/** Moves a session back in that left just now. In the list its row gets the focus. */
async function moveBack(desk: ThreadDesk, { title, thread, session: id }: LeftNotice) {
  const { store, board, mission, machine, project } = desk;
  const from = document.activeElement;
  let back = thread;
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

/** Takes back what a notice tells of. */
export const takeBack = (desk: ThreadDesk, notice: ThreadNotice) =>
  notice.kind === "left" ? moveBack(desk, notice) : undo(desk, notice);

export const openLeft = (desk: ThreadDesk, { session }: LeftNotice) => openPage(desk, session);
