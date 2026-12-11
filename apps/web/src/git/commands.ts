import { showToolsTab } from "../shell/tools-tab";
import { focusTarget, requestFocus } from "./focus";
import { openedGit } from "./holder";
import type { GitStore } from "./store";

/*
  The Git commands, which run outside React on the store of the session open in the centre. Each
  shows the Git tab first. An action waits for the first read of the status, and then does what
  its button would do, which is nothing when the button is disabled.
*/

/** The Git commands can run while a session is open. */
export const gitCommandAvailable = () => openedGit() !== null;

export const filesTarget = () => focusTarget("files");
export const commitTarget = () => focusTarget("commit");

export function showGitFiles() {
  showToolsTab("git");
  requestFocus("files");
}

export function showGitCommit() {
  showToolsTab("git");
  requestFocus("commit");
}

export function refreshGit() {
  const opened = openedGit();
  if (!opened) return;
  const shown = opened.store.isAttached();
  showToolsTab("git");
  // A view that is not drawn yet reads the status as it is drawn.
  if (shown) opened.store.refresh();
}

function runGitAction(act: (store: GitStore) => Promise<void>) {
  const opened = openedGit();
  if (!opened) return;
  showToolsTab("git");
  void opened.store.afterFirstRead().then(() => act(opened.store));
}

export const fetchGit = () => runGitAction((store) => store.fetch());
export const pullGit = () => runGitAction((store) => store.pull());
export const pushGit = () => runGitAction((store) => store.push());
