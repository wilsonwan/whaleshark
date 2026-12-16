import { act, screen, waitFor } from "@testing-library/react";
import { expect, test } from "vite-plus/test";
import { showView } from "../history/history";
import { createMockSource } from "../sessions/mock";
import type { ItemDraft } from "../sessions/mock";
import { renderApp } from "../test/app";
import { project, session, T0 } from "../test/sessions";

const editOf = (path: string): ItemDraft => ({
  id: "e1",
  kind: "tool",
  tool: {
    kind: "edit",
    changes: [
      {
        change: "modified",
        path,
        binary: false,
        hunks: [{ oldStart: 1, newStart: 1, lines: [{ kind: "added", text: "x" }] }],
      },
    ],
  },
  status: "done",
  duration: 400,
  time: T0,
});

const answer: ItemDraft = {
  id: "m1",
  kind: "agent",
  author: "Claude Code",
  model: "Opus",
  text: "Done.",
  streaming: false,
  time: T0 + 1,
};

const shownPaths = () =>
  [...document.querySelectorAll("[data-column] article bdi")].map((path) => path.textContent);

test("a session's changed files show their paths from its project folder or its worktree", async () => {
  const worktreeFolder = "/home/dev/.whaleshark/worktrees/w";
  const source = createMockSource({
    projects: [project("p1", "notes", "/work/notes")],
    sessions: [
      session("a", { project: "p1", title: "In the project" }),
      session("w", {
        project: "p1",
        title: "In a worktree",
        worktree: { branch: "ws/topic", state: "ready" },
      }),
    ],
    timelines: {
      a: [editOf("/work/notes/src/notes.js"), answer],
      w: [editOf(worktreeFolder + "/src/notes.js"), answer],
    },
  });
  renderApp({ source });
  act(() => showView({ kind: "session", id: "a" }));
  await waitFor(() => expect(shownPaths()).toEqual(["src/notes.js"]));
  expect(screen.getByTitle("/work/notes/src/notes.js")).toBeTruthy();
  act(() => showView({ kind: "session", id: "w" }));
  await waitFor(() => expect(shownPaths()).toEqual(["src/notes.js"]));
  expect(screen.getByTitle(worktreeFolder + "/src/notes.js")).toBeTruthy();
});
