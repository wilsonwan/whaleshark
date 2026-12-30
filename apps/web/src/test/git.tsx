import { act, screen, within } from "@testing-library/react";
import { vi } from "vite-plus/test";
import type { FileChange } from "../diff";
import { showView } from "../history/history";
import { createMockSource, type MockSource } from "../sessions/mock";
import type { ForgeSignInSource, Session } from "../sessions";
import { showToolsTab } from "../shell/tools-tab";
import { updateLayout, withTools } from "../layout/layout";
import { renderApp } from "./app";
import type { DictationSource } from "../dictation";
import { project, session } from "./sessions";
import { toolItem, userItem } from "./timeline";
import { createRepository, type MockFile, type MockRepositoryInit } from "../git/mock-repository";
import { createMockGitSource, type MockGitOptions, type MockGitSource } from "../git/mock-source";

export type { MockFile };

export const head = "1".repeat(40);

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

/** Puts other files into the repository of a session, as an agent does. */
export const replaceRepository = (
  git: MockGitSource,
  session: string,
  change: MockRepositoryInit,
) =>
  git.edit(session, (repository) =>
    Object.assign(repository, createRepository(repositoryOf(change))),
  );

export interface GitApp {
  git: MockGitSource;
  sessions: MockSource;
}

export function startGit({
  repositories = { s1: repositoryOf(), s2: repositoryOf() },
  options = {},
  sessions = [session("s1", { title: "Alpha" }), session("s2", { title: "Beta" })],
  signIn,
}: {
  repositories?: MockGitOptions["repositories"];
  options?: Partial<MockGitOptions>;
  sessions?: Session[];
  signIn?: ForgeSignInSource;
} = {}) {
  const sessionSource = createMockSource(
    { projects: [project("p1")], sessions },
    { forgeSignIn: signIn },
  );
  const git = createMockGitSource({
    repositories,
    onPullRequest: sessionSource.setGitLink,
    ...options,
  });
  const rendered = renderApp({ source: sessionSource, git });
  return { ...rendered, git, sessions: sessionSource };
}

export async function openSession(id: string) {
  await act(async () => {
    showView({ kind: "session", id });
    await Promise.resolve();
  });
}

export async function showTool(tab: Parameters<typeof showToolsTab>[0]) {
  await act(async () => {
    showToolsTab(tab);
    await Promise.resolve();
  });
}

export const showGitTab = () => showTool("git");

export const hideTools = () => act(() => updateLayout((state) => withTools(state, false)));

export async function startOpen(...args: Parameters<typeof startGit>) {
  const app = startGit(...args);
  await act(async () => {
    showView({ kind: "session", id: "s1" });
    showToolsTab("git");
    await Promise.resolve();
  });
  return app;
}

export const showPullRequestTab = () => showTool("pull-request");

export async function startPullRequest(...args: Parameters<typeof startGit>) {
  const app = startGit(...args);
  hideTools();
  await openSession("s1");
  await showPullRequestTab();
  return app;
}

const edited = (path: string, ...lines: string[]): FileChange => ({
  change: "modified",
  path,
  binary: false,
  hunks: [
    {
      oldStart: 1,
      newStart: 1,
      lines: lines.map((line) => ({
        kind: line[0] === "+" ? "added" : "removed",
        text: line.slice(1),
      })),
    },
  ],
});

/** Opens a session whose agent edited two files. `show` opens the changes. */
export async function startWithEdits(
  state: "idle" | "working" = "idle",
  dictation?: DictationSource,
) {
  const source = createMockSource({
    projects: [project("p1")],
    sessions: [session("s1", { title: "Alpha", state })],
    timelines: {
      s1: [
        userItem(1),
        toolItem(2, {
          kind: "edit",
          changes: [
            edited("/code/p1/src/a.ts", "-old one", "+new one", "+new two"),
            edited("b.ts", "+other"),
          ],
        }),
      ],
    },
  });
  const send = vi.spyOn(source, "send");
  const git = createMockGitSource({ repositories: { s1: repositoryOf() } });
  const app = renderApp({ source, git, ...(dictation && { dictation }) });
  await openSession("s1");
  const show = async () => {
    await act(async () => {
      showToolsTab("changes");
      await Promise.resolve();
    });
    const panel = screen.getByRole("tabpanel");
    const file = await within(panel).findByRole("region", { name: "src/a.ts" });
    return { panel, file };
  };
  const leave = () =>
    act(async () => {
      showToolsTab("git");
      await Promise.resolve();
    });
  return { ...app, send, show, leave };
}
