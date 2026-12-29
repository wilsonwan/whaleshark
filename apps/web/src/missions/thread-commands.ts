import { giveThreadActs } from "../commands";
import { currentView, getHistory } from "../history";
import { areThreadsShown } from "../layout";
import { commandSource, openedSession, projectKey } from "../sessions";
import { paletteInvoker } from "../shell";
import { type ActPlace, toggleResolved } from "./thread-acts";
import { canEdit, threadDesk, threadShownBy, type ThreadDesk } from "./thread-desk";
import { goToNeighbour } from "./thread-steps";
import { threadAt } from "./thread-row";

interface Shown {
  desk: ThreadDesk;
  id: string;
}

/** The thread that is open beside the chat of its project, while both are on the page. */
function openThreadNow(): Shown | undefined {
  const view = currentView(getHistory());
  const source = commandSource();
  if (!source || view.kind !== "mission" || view.thread === undefined) return undefined;
  const desk = areThreadsShown(projectKey(view)) ? threadDesk(source, view) : undefined;
  return desk && { desk, id: view.thread };
}

function stepThread(step: 1 | -1) {
  const open = openThreadNow();
  if (open) goToNeighbour(open.desk, open.id, step);
}

/** The thread that the keys resolve or open again: that of the row with the focus, or the shown one. */
function resolveTarget(): (Shown & { at: ActPlace; from: Element | null }) | undefined {
  const view = currentView(getHistory());
  const source = commandSource();
  if (!source) return undefined;
  const from = paletteInvoker();
  if (view.kind === "session") {
    const opened = openedSession();
    const shown = opened && threadShownBy(opened.source, opened.session);
    return shown ? { ...shown, at: "page", from } : undefined;
  }
  if (view.kind !== "mission") return undefined;
  const row = threadAt(from)?.id;
  const desk = row === undefined ? undefined : threadDesk(source, view);
  if (desk && row !== undefined) return { desk, id: row, at: "row", from };
  const open = openThreadNow();
  return open && { ...open, at: "open", from };
}

const editable = () => {
  const target = resolveTarget();
  const thread = target?.desk.board.thread(target.id);
  return target && canEdit(target.desk, thread) ? { ...target, thread } : undefined;
};

function toggleResolvedNow() {
  const target = editable();
  if (target) void toggleResolved(target.desk, target.id, target.at, target.from);
}

giveThreadActs({
  isBesideChat: () => openThreadNow() !== undefined,
  step: stepThread,
  hasTarget: () => editable() !== undefined,
  isTargetResolved: () => editable()?.thread.state === "resolved",
  toggleResolved: toggleResolvedNow,
});
