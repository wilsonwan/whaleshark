import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { useFastClock } from "../test/fast-clock";
import { renderApp } from "../test/app";
import { project, session } from "../test/sessions";
import { cardDelay } from "../ui/hover-card";
import { rememberIssue, linkIssue } from "./issue-link";
import { createMockSource } from "./mock";
import type { Session } from "./model";
import { sampleLinks } from "./sample-links";

beforeEach(useFastClock);

afterEach(() => vi.restoreAllMocks());

function start(sessions: Session[], links?: string) {
  const source = createMockSource({
    projects: [project("p1", "lantern")],
    sessions,
    ...(links && { links: { [links]: sampleLinks(Date.now()) } }),
  });
  return { ...renderApp({ source }), source };
}

const row = (title: string) => screen.getByRole("button", { name: new RegExp(`^${title},`) });
const card = () => document.querySelector<HTMLElement>("[data-hover-card]");
const opened = () => waitFor(() => expect(card()).toBeTruthy());
const over = (title: string) =>
  fireEvent.pointerOver(row(title), { pointerType: "mouse", buttons: 0 });

/** Lets far more than the rest pass after an action, with no card to show for it. */
function expectNoCardAfter(action: () => void) {
  action();
  act(() => {
    vi.advanceTimersByTime(cardDelay * 4);
  });
  expect(card()).toBeNull();
}

test("the card shows the whole session, and the row's description says the same", async () => {
  start(
    [
      session("a", {
        title: "Work",
        line: { kind: "answer", text: "All of it is done" },
        worktree: { branch: "ws/work", state: "ready" },
        model: "sample-large",
        earlierAgents: [{ id: "codex", name: "Codex" }],
        startedBy: "b",
      }),
      session("b", { title: "Planner" }),
      session("c", { title: "Helper", parent: "a" }),
    ],
    "a",
  );
  over("Work");
  act(() => {
    vi.advanceTimersByTime(400);
  });
  expect(card()).toBeNull();
  await opened();
  const shown = within(card()!);
  for (const text of [
    "Work",
    "All of it is done",
    "lantern",
    "Before: Codex",
    "Planner",
    "1 subagent",
  ])
    expect(shown.getByText(text)).toBeTruthy();
  expect(card()!.textContent).toContain("ws/work worktree");
  expect(await shown.findByText(/#100/)).toBeTruthy();
  expect(card()!.textContent).toContain("Sample large Sample agent");
  expect(card()!.textContent).toContain("#88 The tunnel stays down after the laptop wakes");
  expect(document.activeElement).toBe(document.body);
  const description = document.getElementById(row("Work").getAttribute("aria-describedby")!)!;
  for (const text of [
    "All of it is done",
    "Worktree · ws/work",
    "Model Sample large",
    "Before: Codex",
    "Started by Planner",
    "1 subagent",
    "#100 Reconnect the tunnel",
  ])
    expect(description.textContent).toContain(text);
});

test("without links from the server it shows the pull request, the issue and the project's branch", async () => {
  const { source } = start([
    session("a", {
      title: "Work",
      pullRequest: { number: 7, state: "open", checks: "passed", failed: 0, pending: 0 },
    }),
  ]);
  const bases = vi.spyOn(source, "listBases");
  rememberIssue("p1", { number: 97, state: "open", stateReason: null });
  linkIssue("p1", "a", 97);
  expect(bases).not.toHaveBeenCalled();
  over("Work");
  await opened();
  expect(card()!.textContent).toContain("Pull request 7, open, checks passed");
  expect(card()!.textContent).toContain("Issue #97, open");
  expect(await within(card()!).findByText("main")).toBeTruthy();
});

test("a subagent shows the worktree of the session above it", async () => {
  start([
    session("a", { title: "Work", worktree: { branch: "ws/work", state: "ready" } }),
    session("b", { title: "Helper", parent: "a" }),
  ]);
  fireEvent.click(screen.getByRole("button", { name: "Show subagents of Work" }));
  over("Helper");
  await opened();
  expect(card()!.textContent).toContain("ws/work worktree");
});

test("it moves at once to the next row, and closes on leaving, a key, a press and a scroll", async () => {
  start([session("a", { title: "One" }), session("b", { title: "Two" })]);
  over("One");
  await opened();
  over("Two");
  expect(card()!.dataset.hoverCard).toBe("b");
  fireEvent.pointerOver(screen.getByRole("heading", { name: "Recent" }));
  await waitFor(() => expect(card()).toBeNull());
  for (const close of [
    () => fireEvent.keyDown(document.body, { key: "a" }),
    () => fireEvent.pointerDown(document.body),
    () => fireEvent.scroll(row("One").closest("ul")!),
  ]) {
    over("One");
    await opened();
    close();
    expect(card()).toBeNull();
    fireEvent.pointerOver(screen.getByRole("heading", { name: "Recent" }));
  }
});

test("the keyboard opens it after the same rest, and it stays away while a menu is open or a button is held", async () => {
  const { user } = start([
    session("a", { title: "One", pinnedAt: 1, earlierAgents: [{ id: "codex", name: "Codex" }] }),
    session("b"),
  ]);
  await user.tab();
  act(() => row("One").focus());
  await opened();
  expect(document.activeElement).toBe(row("One"));
  expect(card()!.textContent).toContain("Pinned");
  expect(card()!.textContent).toContain("Before: Codex");
  expect(card()!.textContent).toContain("1m");
  expect(card()!.querySelector("[data-project-icon]")).toBeTruthy();
  await user.keyboard("{Shift>}{F10}{/Shift}");
  expect(await screen.findByRole("menu")).toBeTruthy();
  expect(card()).toBeNull();
  expectNoCardAfter(() => over("Session b"));
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  fireEvent.keyDown(document.body, { key: "a" });
  fireEvent.pointerOver(screen.getByRole("heading", { name: "Recent" }));
  expectNoCardAfter(() =>
    fireEvent.pointerOver(row("Session b"), { pointerType: "mouse", buttons: 1 }),
  );
});
