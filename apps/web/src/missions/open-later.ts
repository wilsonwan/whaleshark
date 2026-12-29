import { isMessageBox } from "../composer";
import { currentView, getHistory, sameView, subscribeHistory } from "../history";
import {
  getLayout,
  projectOverlay,
  type ProjectPaneChoice,
  projectPaneOf,
  subscribeProjectPanes,
} from "../layout";
import { openThread, projectKey, wantThreadFocus } from "../sessions";

/**
 * Opens a thread beside the chat later, unless the person went on to something else meanwhile or
 * there is no room for both. A new call takes the place of the one before. The focus stays.
 */
export function openLater(machine: string, mission: string) {
  const project = projectKey({ machine, id: mission });
  let waiting: { thread: string; stop: () => void } | null = null;

  function forget() {
    waiting?.stop();
    waiting = null;
  }

  function expect(thread: string) {
    forget();
    const view = currentView(getHistory());
    const pane = projectPaneOf(project);
    const isSame = (key: keyof ProjectPaneChoice) => projectPaneOf(project)[key] === pane[key];
    const look = () => {
      const isHere = sameView(currentView(getHistory()), view);
      if (!isHere || !isSame("open") || !isSame("tab") || !isSame("thread")) forget();
    };
    const onInput = ({ target }: Event) => {
      if (isMessageBox(target)) forget();
    };
    const stops = [subscribeHistory(look), subscribeProjectPanes(look)];
    document.addEventListener("input", onInput, true);
    waiting = {
      thread,
      stop() {
        document.removeEventListener("input", onInput, true);
        for (const stop of stops) stop();
      },
    };
  }

  return {
    expect,
    /** Without a thread, whatever is waited for. */
    forget(thread?: string) {
      if (thread === undefined || waiting?.thread === thread) forget();
    },
    /** The thread can be opened now. */
    arrived(thread: string) {
      if (waiting?.thread !== thread) return;
      forget();
      if (projectOverlay(getLayout().window)) return;
      openThread(machine, mission, thread, () => wantThreadFocus(null));
    },
  };
}
