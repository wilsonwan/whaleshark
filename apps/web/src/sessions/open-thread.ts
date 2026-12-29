import {
  currentView,
  getHistory,
  leaveThreadView,
  type MissionPlace,
  onHistoryMove,
  openThreadView,
  samePage,
  showView,
  subscribeHistory,
  type View,
} from "../history";
import {
  areThreadsShown,
  changeProjectPane,
  closeSidebarOver,
  coverChat,
  coversChat,
  getLayout,
  pageCovered,
  projectOverlay,
  projectPaneOf,
  showThreads,
  uncoverChat,
} from "../layout";
import { commandSource } from "./current";
import { opening } from "./opening";
import { wantThreadFocus } from "./thread-focus";
import { coordinatorOf, projectKey } from "./thread-session";

const isNarrow = () => projectOverlay(getLayout().window);

/** The places of a project without a thread that were left while its pane stood before the chat. */
const leftCovered = new WeakSet<View>();

function noteLeft(left: View, entered: MissionPlace) {
  if (left.kind !== "mission" || left.thread !== undefined || !samePage(left, entered)) return;
  if (coversChat(projectKey(left))) leftCovered.add(left);
  else leftCovered.delete(left);
}

/**
 * Opens a project with one of its threads beside the chat, and its pane when that is closed. In a
 * narrow window the thread shows in the place of the chat.
 */
export function openThread(machine: string, mission: string, thread: string, onShown?: () => void) {
  const place: MissionPlace = { kind: "mission", machine, id: mission, thread };
  const project = projectKey(place);
  const left = currentView(getHistory());
  const from = document.activeElement;
  openThreadView(place, () => {
    noteLeft(left, place);
    showThreads(project);
    wantThreadFocus({ project, thread, on: "thread", from });
    onShown?.();
  });
}

/** Shows the open thread, also behind a closed pane, and puts the cursor into its message box. */
export function showOpenThread() {
  const view = currentView(getHistory());
  if (view.kind !== "mission" || view.thread === undefined) return;
  const project = projectKey(view);
  const from = document.activeElement;
  closeSidebarOver();
  showThreads(project);
  wantThreadFocus({ project, thread: view.thread, on: "box", from });
}

function openingChat(place: MissionPlace) {
  const source = commandSource();
  const chat = source && coordinatorOf(source, place);
  const session = chat && source.getState()?.sessions.find(({ id }) => id === chat);
  if (!session) return undefined;
  return opening(source, session, () => pageCovered() || coversChat(projectKey(place)));
}

/** Opens a project as the person left it, with the thread that was open, and marks its chat read. */
export function openMission(machine: string, mission: string, onShown?: () => void) {
  const place: MissionPlace = { kind: "mission", machine, id: mission };
  const { thread } = projectPaneOf(projectKey(place));
  const read = openingChat(place);
  showView(thread === undefined ? place : { ...place, thread }, () => {
    onShown?.();
    read?.();
  });
}

/** Opens a project as `openMission` does, with this thread beside its chat as `openThread` shows it. */
export function openMissionWithThread(machine: string, mission: string, thread: string) {
  openThread(machine, mission, thread, openingChat({ kind: "mission", machine, id: mission }));
}

/** Leads from the open thread to the list of the threads of its project, there to its row or `next`. */
export function leaveThread(next?: readonly string[]) {
  const left = currentView(getHistory());
  if (left.kind !== "mission" || left.thread === undefined) return;
  const project = projectKey(left);
  const { thread } = left;
  const from = document.activeElement;
  leaveThreadView(() => {
    showThreads(project);
    wantThreadFocus({ project, thread, on: "list", from, ...(next && { next }) });
  });
}

onHistoryMove((left, entered) => {
  if (entered.kind !== "mission") return;
  const project = projectKey(entered);
  const isOnPage = currentView(getHistory()) === entered;
  const from = document.activeElement;
  if (entered.thread !== undefined) {
    noteLeft(left, entered);
    showThreads(project);
    const isInPane = !!from?.closest('[data-region="project"]');
    if (isOnPage)
      wantThreadFocus({
        project,
        thread: entered.thread,
        on: "thread",
        from: isInPane ? from : null,
      });
    return;
  }
  if (left.kind !== "mission" || left.thread === undefined || !samePage(left, entered)) return;
  if (isNarrow()) {
    if (leftCovered.has(entered)) coverChat(project);
    else uncoverChat();
  }
  if (isOnPage && areThreadsShown(project))
    wantThreadFocus({ project, thread: left.thread, on: "list", from });
});

subscribeHistory(() => {
  const view = currentView(getHistory());
  if (view.kind !== "mission") return;
  const project = projectKey(view);
  if (projectPaneOf(project).thread !== view.thread)
    changeProjectPane(project, { thread: view.thread });
});
