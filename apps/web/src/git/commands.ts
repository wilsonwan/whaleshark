import { showToolsTab } from "../shell/tools-tab";
import { focusTarget, requestFocus } from "./focus";
import { githubAddress } from "./publish";
import { openedGit } from "./holder";
import type { GitStore } from "./store";

export const gitCommandAvailable = () => openedGit() !== null;

export const filesTarget = () => focusTarget("files");
export const commitTarget = () => focusTarget("commit");

export function showGitFiles() {
  openedGit()?.store.cancelPublish();
  showToolsTab("git");
  requestFocus("files");
}

export function showGitCommit() {
  openedGit()?.store.cancelPublish();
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

export const publishTarget = () => focusTarget("publish");
export const canPublish = () => openedGit()?.store.canPublish() ?? false;
export const canRefreshPullRequest = () => openedGit()?.store.canRefreshPullRequest() ?? false;
export const pullRequestUrl = () =>
  githubAddress(openedGit()?.store.getSnapshot().reading?.pullRequest?.url);

export function showPublish() {
  const opened = openedGit();
  if (!opened?.store.canPublish()) return;
  showToolsTab("git");
  opened.store.openPublish();
  requestFocus("publish");
}

export function refreshPullRequest() {
  const opened = openedGit();
  if (!opened?.store.canRefreshPullRequest()) return;
  showToolsTab("git");
  opened.store.readPullRequest("force");
}

export function openPullRequest() {
  const url = pullRequestUrl();
  if (url) window.open(url, "_blank", "noopener,noreferrer");
}
