import { showToolsTab } from "../shell/tools-tab";
import { focusTarget, requestFocus } from "./focus";
import { githubAddress } from "./publish";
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
export function pushTitle() {
  const store = openedGit()?.store;
  const status = store?.getSnapshot().status;
  const repo = status?.kind === "shown" && status.status.repository;
  return repo && store?.offersGitHub(repo) ? "Git: Put on GitHub" : "Git: Push";
}

export const pushGit = () => runGitAction((store) => store.push());

export const publishTarget = () => focusTarget("publish");
function currentPullRequestStore() {
  const opened = openedGit();
  if (!opened) return null;
  const { store, session } = opened;
  const link = store.getSnapshot().reading?.pullRequest;
  const summary = session.pullRequest;
  if (!store.isAttached() && (link?.number !== summary?.number || link?.state !== summary?.state))
    return null;
  return store;
}

export const canPublish = () => currentPullRequestStore()?.canPublish() ?? false;
export const canRefreshPullRequest = () =>
  currentPullRequestStore()?.canRefreshPullRequest() ?? false;
export const pullRequestUrl = () =>
  githubAddress(currentPullRequestStore()?.getSnapshot().reading?.pullRequest?.url);

export function showPublish() {
  const store = currentPullRequestStore();
  if (!store?.canPublish()) return;
  showToolsTab("pull-request");
  store.openPublish();
  requestFocus("publish");
}

export function refreshPullRequest() {
  const store = currentPullRequestStore();
  if (!store?.canRefreshPullRequest()) return;
  showToolsTab("pull-request");
  store.readPullRequest("force");
}

export function openPullRequest() {
  const url = pullRequestUrl();
  if (url) window.open(url, "_blank", "noopener,noreferrer");
}
