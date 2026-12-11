import { showToolsTab } from "../shell/tools-tab";
import { focusTarget, requestFocus } from "./focus";
import { openedGit } from "./holder";
import type { GitStore } from "./store";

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
  const attachWillRead = !opened.store.isAttached();
  showToolsTab("git");
  if (!attachWillRead) opened.store.refresh();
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
