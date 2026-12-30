import { errorCode } from "@whaleshark/protocol";
import { focusComposer } from "../composer";
import { plainText } from "../git";
import { currentView, getHistory } from "../history";
import { areThreadsShown } from "../layout";
import {
  leaveThread,
  MissionError,
  openSessionPage,
  type Outcome,
  projectKey,
  readMark,
  type Session,
  wantThreadFocus,
} from "../sessions";
import { openById } from "./act";
import {
  canTick,
  canUndoResolution,
  isAtProject,
  isResolved,
  membersOf,
  type NamedOne,
  rowsOf,
  sessionOf,
  type ThreadDesk,
  type ThreadNotice,
  type Trouble,
} from "./thread-desk";
import { holdOf, holdWords, waitsForAnswer } from "./threads";

/** Where the person does something with a thread. */
export type ActPlace = "row" | "open" | "page";

/** The longest that the app takes to know what the server has answered already. */
const knownMs = 2000;

export function whenKnown({ board, store }: ThreadDesk, isKnown: () => boolean) {
  return new Promise<void>((resolve) => {
    if (isKnown()) return resolve();
    const end = () => {
      clearTimeout(timer);
      for (const stop of stops) stop();
      resolve();
    };
    const look = () => {
      if (isKnown()) end();
    };
    const stops = [board.subscribe(look), store.subscribe(look)];
    const timer = setTimeout(end, knownMs);
  });
}

export const nameOf = ({ board }: ThreadDesk, id: string) =>
  plainText(board.thread(id)?.title ?? "");

const inPlace = (
  desk: ThreadDesk,
  id: string,
  set: "busy" | "ticked",
  isIn: boolean,
): ReadonlySet<string> => {
  const next = new Set(desk.read()[set]);
  if (isIn) next.add(id);
  else next.delete(id);
  return next;
};

interface Refusal {
  text: string;
  code: string;
}

const refusalOf = (problem: unknown): Refusal => ({
  text: problem instanceof Error ? problem.message : "That did not work.",
  code: problem instanceof MissionError ? problem.code : "",
});

/** Does one thing at a time with a thread. Gives what went wrong, and null when it was done. */
export async function act(
  desk: ThreadDesk,
  id: string,
  work: () => Promise<unknown>,
): Promise<Refusal | null | "busy"> {
  if (desk.read().busy.has(id)) return "busy";
  desk.change({ busy: inPlace(desk, id, "busy", true) });
  try {
    await work();
    return null;
  } catch (problem) {
    return refusalOf(problem);
  } finally {
    desk.change({ busy: inPlace(desk, id, "busy", false) });
  }
}

/** Tells what went wrong, or takes back what an earlier action told. True when it was done. */
export function settle(desk: ThreadDesk, title: string, result: Awaited<ReturnType<typeof act>>) {
  if (result === "busy") return false;
  desk.change({ troubles: result ? [{ title, text: result.text }] : [] });
  return result === null;
}

const orThrow = <Value>(outcome: Outcome<Value>): Value => {
  if (!outcome.ok) throw new MissionError(outcome.failure.message, outcome.failure.code);
  return outcome.value;
};

async function setResolved(desk: ThreadDesk, id: string, resolved: boolean) {
  await desk.store.call("missions.changeThread", { id: desk.mission, thread: id, resolved });
  await whenKnown(desk, () => isResolved(desk, id) === resolved);
}

let notices = 0;
type Told<One> = One extends { key: number } ? Omit<One, "key"> : never;
/** Tells what was done, on the page of the project unless `isElsewhere`. */
export const tell = (desk: ThreadDesk, notice: Told<ThreadNotice>, isElsewhere = false) => {
  if (isElsewhere || isAtProject(desk))
    desk.change({ notice: { ...notice, key: ++notices }, isHeld: false });
};

/** Whether the person left the focus at `from`, or it was lost with what had it. */
export function isUnmoved(from: Element | null) {
  const now = document.activeElement;
  return !now || now === document.body || now === from || !!now.closest('[role="menu"]');
}

export const isListShown = ({ project }: ThreadDesk) => {
  const view = currentView(getHistory());
  return (
    view.kind === "mission" &&
    view.thread === undefined &&
    projectKey(view) === project &&
    areThreadsShown(project)
  );
};

export const isOpen = ({ project }: ThreadDesk, id: string) => {
  const view = currentView(getHistory());
  return view.kind === "mission" && view.thread === id && projectKey(view) === project;
};

/** The rows after a thread in the list, and then those before it, the nearest first. */
export function around(rows: readonly string[], id: string) {
  const at = rows.indexOf(id);
  return at < 0 ? [] : [...rows.slice(at + 1), ...rows.slice(0, at).reverse()];
}

const isShownBy = (session: Session) => {
  const view = currentView(getHistory());
  return view.kind === "session" && view.id === session.id;
};

/**
 * Resolves a thread without asking. `from` is what has the focus, or gets it back from the menu:
 * once that lost it to something else, the place and the focus are left alone.
 */
export async function resolve(desk: ThreadDesk, id: string, at: ActPlace, from: Element | null) {
  const title = nameOf(desk, id);
  const members = membersOf(desk, id);
  const hold = holdOf(members);
  if (hold) return desk.change({ troubles: [{ title, text: holdWords[hold] }] });
  if (desk.read().busy.has(id)) return;
  const next = around(
    rowsOf(desk).map((row) => row.id),
    id,
  );
  desk.leaving.set(id, next);
  const isDone = settle(desk, title, await act(desk, id, () => setResolved(desk, id, true)));
  if (!isDone) {
    desk.leaving.delete(id);
    return;
  }
  if (at === "page") return;
  tell(desk, {
    kind: "resolved",
    threads: [{ id, title }],
    closedQuestion: waitsForAnswer(members),
  });
  if (at === "open" && isOpen(desk, id) && isUnmoved(from)) leaveThread(next);
}

/** Opens a resolved thread again. Its message box gets the focus, unless that was done in the list. */
export async function reopen(desk: ThreadDesk, id: string, at: ActPlace, from: Element | null) {
  const title = nameOf(desk, id);
  desk.leaving.delete(id);
  const isDone = settle(desk, title, await act(desk, id, () => setResolved(desk, id, false)));
  if (!isDone || at === "row" || !isUnmoved(from)) return;
  const session = sessionOf(desk, id);
  if (session && (isOpen(desk, id) || isShownBy(session))) focusComposer(session.id);
}

export const toggleResolved = (desk: ThreadDesk, id: string, at: ActPlace, from: Element | null) =>
  (desk.board.thread(id)?.state === "resolved" ? reopen : resolve)(desk, id, at, from);

/** Takes back what the notice tells of. The focus goes to the row of its first thread. */
export async function undo(desk: ThreadDesk, notice: Exclude<ThreadNotice, { kind: "left" }>) {
  const from = document.activeElement;
  const troubles: Trouble[] = [];
  const first = notice.kind === "resolved" ? notice.threads[0]!.id : notice.thread;
  if (notice.kind === "named") {
    const { thread, name, before } = notice;
    const session = sessionOf(desk, thread);
    if (!session) return;
    const result = await act(desk, thread, async () => {
      orThrow(await desk.source.rename(session.id, before, session.title));
      await whenKnown(desk, () => desk.board.thread(thread)?.title !== name);
    });
    if (!settle(desk, plainText(name), result)) return;
  } else {
    for (const { id, title } of notice.threads) {
      if (!canUndoResolution(desk, id)) continue;
      desk.leaving.delete(id);
      const result = await act(desk, id, () => setResolved(desk, id, false));
      if (result === null || result === "busy") continue;
      troubles.push({ title, text: result.text });
      if (result.code === "lost") break;
    }
    desk.change({ troubles });
    if (troubles.length === notice.threads.length) return;
  }
  if (!isUnmoved(from)) return;
  const { project } = desk;
  const view = currentView(getHistory());
  if (isListShown(desk)) wantThreadFocus({ project, thread: first, on: "list", from });
  else if (view.kind === "mission" && view.thread !== undefined && areThreadsShown(project))
    wantThreadFocus({ project, thread: view.thread, on: "box", from });
}

export function pin(desk: ThreadDesk, session: Session, id: string, isPinned: boolean) {
  const { source } = desk;
  return changeSession(desk, id, async () => {
    orThrow(await (isPinned ? source.pin(session.id) : source.unpin(session.id)));
  });
}

export function markUnread(desk: ThreadDesk, session: Session, id: string, unread: boolean) {
  const { source } = desk;
  return changeSession(desk, id, async () => {
    orThrow(await (unread ? source.markUnread(session.id) : readMark(source, session)));
  });
}

async function changeSession(desk: ThreadDesk, id: string, work: () => Promise<void>) {
  const title = nameOf(desk, id);
  settle(desk, title, await act(desk, id, work));
}

/** Gives the thread a written name at once. */
export async function suggest(desk: ThreadDesk, session: Session, id: string) {
  const before = desk.board.thread(id)?.title ?? session.title;
  let name = "";
  const result = await act(desk, id, async () => {
    name = orThrow(await desk.source.suggestName(session.id, session.title));
    await whenKnown(desk, () => desk.board.thread(id)?.title === name);
  });
  if (!settle(desk, plainText(before), result) || name === before) return;
  tell(desk, { kind: "named", thread: id, name, before });
}

/** Gives a thread a name. False when it was changed elsewhere since `expected`. */
export async function rename(
  desk: ThreadDesk,
  id: string,
  text: string,
  expected: string,
): Promise<boolean> {
  const title = text.trim();
  const now = desk.board.thread(id)?.title;
  const session = sessionOf(desk, id);
  if (!title || !session || title === expected || title === now) return true;
  if (now !== expected) return false;
  const result = await act(desk, id, async () => {
    orThrow(await desk.source.rename(session.id, title, session.title));
    await whenKnown(desk, () => desk.board.thread(id)?.title === title);
  });
  settle(desk, plainText(expected), result);
  return result === null || result === "busy" || result.code !== errorCode.sessionBusy;
}

/** Opens the page of a session of a thread, by its whole id, with the cursor in the message box. */
export const openPage = ({ source }: ThreadDesk, id: string) =>
  openById(source, id, () => {
    const session = source.getState()?.sessions.find((row) => row.id === id);
    if (!session) return;
    openSessionPage(source, session);
    requestAnimationFrame(() => focusComposer(id));
  });

export const toggleTick = (desk: ThreadDesk, id: string) =>
  desk.change({ ticked: inPlace(desk, id, "ticked", !desk.read().ticked.has(id)) });

/** Takes the ticks away from what is not in `ids`, or from everything. */
export function keepTicks(desk: ThreadDesk, ids: ReadonlySet<string> = new Set()) {
  const { ticked } = desk.read();
  const kept = [...ticked].filter((id) => ids.has(id));
  if (kept.length !== ticked.size) desk.change({ ticked: new Set(kept) });
}

/** Takes every tick away, and puts the focus on the first row that had one if `from` lost it. */
export function clearTicks(desk: ThreadDesk, from: Element | null) {
  const { ticked } = desk.read();
  const first = rowsOf(desk).find((row) => ticked.has(row.id));
  keepTicks(desk);
  if (first && isListShown(desk))
    wantThreadFocus({ project: desk.project, thread: first.id, on: "list", from });
}

/** Resolves the ticked threads one after the other, in the order of the list. */
export async function resolveTicked(desk: ThreadDesk, from: Element | null) {
  const { ticked, isResolving } = desk.read();
  if (isResolving) return;
  const rows = rowsOf(desk);
  const chosen = rows.filter((row) => ticked.has(row.id) && canTick(desk, row));
  const done: NamedOne[] = [];
  const troubles: Trouble[] = [];
  let closedQuestion = false;
  desk.change({ isResolving: true });
  for (const { id } of chosen) {
    const title = nameOf(desk, id);
    const members = membersOf(desk, id);
    const hold = holdOf(members);
    const result = hold
      ? { text: holdWords[hold], code: "" }
      : await act(desk, id, () => setResolved(desk, id, true));
    if (result === null) {
      done.push({ id, title });
      closedQuestion ||= waitsForAnswer(members);
      desk.change({ ticked: inPlace(desk, id, "ticked", false) });
    } else if (result !== "busy") {
      troubles.push({ title, text: result.text, isLeft: true });
      if (result.code === "lost") break;
    }
  }
  desk.change({ isResolving: false, troubles });
  const last = done.at(-1);
  if (!last) return;
  tell(desk, { kind: "resolved", threads: done, closedQuestion });
  if (!isListShown(desk) || !isUnmoved(from)) return;
  const gone = new Set(done.map(({ id }) => id));
  const next = around(
    rows.map((row) => row.id),
    last.id,
  ).filter((id) => !gone.has(id));
  wantThreadFocus({ project: desk.project, thread: last.id, on: "list", from, next });
}
