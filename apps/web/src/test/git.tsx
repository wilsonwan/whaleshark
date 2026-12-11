import { act } from "@testing-library/react";
import { showView } from "../history/history";
import { createMockSource, type MockSource } from "../sessions/mock";
import type { Session } from "../sessions/model";
import { showToolsTab } from "../shell/tools-tab";
import { renderApp } from "./app";
import { project, session } from "./sessions";
import type { MockFile, MockRepositoryInit } from "../git/mock-repository";
import { createMockGitSource, type MockGitOptions, type MockGitSource } from "../git/mock-source";

export const head = "1".repeat(40);

/** A repository with a staged, a changed and an untracked file, a file in both, and a staged rename. */
export const sampleFiles = (): MockFile[] => [
  {
    path: "src/app.ts",
    head: "1\n2\n3\n",
    index: "1\n2\nthree\n",
    worktree: "1\n2\nthree\nfour\n",
  },
  {
    path: "docs/guide.md",
    head: "# Guide\n",
    index: "# Guide\nMore\n",
    worktree: "# Guide\nMore\n",
  },
  { path: "src/old-name.ts", head: "export const a = 1;\n" },
  { path: "src/new-name.ts", index: "export const a = 1;\n", worktree: "export const a = 1;\n" },
  { path: "package.json", head: "{}\n", index: "{}\n", worktree: '{ "type": "module" }\n' },
  { path: "notes.txt", worktree: "todo\n" },
];

export function repositoryOf(change: MockRepositoryInit = {}): MockRepositoryInit {
  return {
    head,
    upstream: { name: "origin/main", ahead: 1, behind: 0 },
    files: sampleFiles(),
    ...change,
  };
}

export interface GitApp {
  git: MockGitSource;
  sessions: MockSource;
}

/**
  The app with two sessions, `s1` and `s2`, and a mock Git source, with no session open and the
  tools pane hidden.
*/
export function startGit({
  repositories = { s1: repositoryOf(), s2: repositoryOf() },
  options = {},
  sessions = [session("s1", { title: "Alpha" }), session("s2", { title: "Beta" })],
}: {
  repositories?: MockGitOptions["repositories"];
  options?: Partial<MockGitOptions>;
  sessions?: Session[];
} = {}) {
  const sessionSource = createMockSource({ projects: [project("p1")], sessions });
  const git = createMockGitSource({ repositories, ...options });
  const rendered = renderApp({ source: sessionSource, git });
  return { ...rendered, git, sessions: sessionSource };
}

export async function openSession(id: string) {
  await act(async () => {
    showView({ kind: "session", id });
    await Promise.resolve();
  });
}

export async function showGitTab() {
  await act(async () => {
    showToolsTab("git");
    await Promise.resolve();
  });
}

/** Starts the app with session `s1` open and the Git tab shown. */
export async function startOpen(...args: Parameters<typeof startGit>) {
  const app = startGit(...args);
  await openSession("s1");
  await showGitTab();
  return app;
}
