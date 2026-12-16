import { act, screen, waitFor, within } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { goBack, showView } from "../history/history";
import { createMockSource, type ItemDraft } from "../sessions/mock";
import { renderApp } from "../test/app";
import { needing, project, session, T0 } from "../test/sessions";

const run: ItemDraft = {
  kind: "subagent",
  id: "run",
  time: T0,
  name: "Reviewer",
  description: "Read the change",
  status: "running",
  progress: null,
  result: null,
  resultCut: false,
  duration: null,
  depth: null,
};
const finished: ItemDraft = { ...run, id: "old", name: "Planner", status: "done" };

function start() {
  const source = createMockSource({
    projects: [project("p1")],
    sessions: [
      session("a"),
      session("b", { parent: "a", state: "working", title: "Writer" }),
      session("c", { parent: "a", title: "Tester" }),
    ],
    timelines: { a: [finished, run] },
  });
  return { ...renderApp({ source }), source };
}

async function openMenu(user: ReturnType<typeof renderApp>["user"]) {
  await act(async () => showView({ kind: "session", id: "a" }));
  screen.getByRole("button", { name: "Session menu" }).focus();
  await user.keyboard("{Enter}");
  return screen.findByRole("menu");
}

test("the session menu shows the subagents, running ones first, each stopped after a question", async () => {
  const { user, source } = start();
  const stop = vi.spyOn(source, "stop");
  const stopSubagent = vi.spyOn(source, "stopSubagent");
  await user.click(within(await openMenu(user)).getByRole("menuitem", { name: "Show subagents" }));
  expect(screen.getByRole("tab", { name: "Subagents" }).getAttribute("aria-selected")).toBe("true");
  const view = await screen.findByRole("region", { name: "Subagents" });
  await within(view).findByText("Reviewer");
  expect(
    within(view)
      .getAllByRole("article")
      .map(
        (entry) =>
          entry.getAttribute("aria-label") ?? entry.textContent?.match(/Reviewer|Planner/)?.[0],
      ),
  ).toEqual(["Writer", "Tester", "Reviewer", "Planner"]);
  expect(within(view).queryByRole("button", { name: "Stop Tester" })).toBeNull();
  expect(within(view).queryByRole("button", { name: "Stop Planner" })).toBeNull();

  await user.click(within(view).getByRole("button", { name: "Stop Writer" }));
  let dialog = await screen.findByRole("dialog", { name: "Stop this subagent?" });
  await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(stop).not.toHaveBeenCalled();
  await user.click(within(view).getByRole("button", { name: "Stop Writer" }));
  dialog = await screen.findByRole("dialog", { name: "Stop this subagent?" });
  await user.click(within(dialog).getByRole("button", { name: "Stop" }));
  expect(stop).toHaveBeenCalledWith("b");

  await user.click(within(view).getByRole("button", { name: "Stop Reviewer" }));
  dialog = await screen.findByRole("dialog", { name: "Stop this subagent?" });
  await user.click(within(dialog).getByRole("button", { name: "Stop" }));
  await waitFor(() => expect(stopSubagent).toHaveBeenCalledWith("a", "run"));
  await waitFor(() =>
    expect(within(view).queryByRole("button", { name: "Stop Reviewer" })).toBeNull(),
  );
});

test("a child opens from the list", async () => {
  const { user } = start();
  await user.click(within(await openMenu(user)).getByRole("menuitem", { name: "Show subagents" }));
  const view = await screen.findByRole("region", { name: "Subagents" });
  await user.click(within(view).getByRole("button", { name: "Open session Tester" }));
  expect(
    within(screen.getByRole("main", { name: "Main" })).getAllByText("Tester").length,
  ).toBeGreaterThan(0);
});

test("Continue in opens a page that says it is coming soon", async () => {
  const { user } = start();
  await user.click(within(await openMenu(user)).getByRole("menuitem", { name: "Continue in…" }));
  const page = await screen.findByRole("region", { name: "Continue in" });
  expect(within(page).getByText("Coming soon")).toBeTruthy();
  act(() => goBack());
  expect(screen.queryByRole("region", { name: "Continue in" })).toBeNull();
});

const summary = /^\d+ subagents?( ·|$)/;

test("the line above the composer counts what the tab lists, subagents the conversation has not loaded included", async () => {
  const messages = Array.from({ length: 60 }, (_, index): ItemDraft => ({
    id: `u${index}`,
    kind: "user",
    text: `Message ${index}`,
    time: T0,
  }));
  const source = createMockSource({
    projects: [project("p1")],
    sessions: [
      session("a"),
      session("b", { parent: "a", state: "working", title: "Writer" }),
      needing("c", "approval", T0, { parent: "a", title: "Tester" }),
      session("d", { parent: "b", title: "Helper" }),
      session("e", { parent: "a", archivedAt: T0, title: "Shelved" }),
    ],
    timelines: { a: [finished, ...messages, run] },
  });
  const { user } = renderApp({ source });
  await act(async () => showView({ kind: "session", id: "a" }));
  const line = await screen.findByRole(
    "button",
    { name: "5 subagents · 2 running · 1 needs you" },
    { timeout: 3000 },
  );
  const conversation = screen.getByRole("region", { name: "Conversation" });
  expect(within(conversation).queryByText("Planner")).toBeNull();

  await user.click(line);
  expect(screen.getByRole("tab", { name: "Subagents" }).getAttribute("aria-selected")).toBe("true");
  const view = await screen.findByRole("region", { name: "Subagents" });
  await within(view).findByText("Planner");
  expect(within(view).getAllByRole("article")).toHaveLength(5);

  act(() => source.put({ sessions: [session("b", { parent: "a", title: "Writer" })] }));
  expect(screen.getByRole("button", { name: "5 subagents · 1 running · 1 needs you" })).toBe(line);
  expect(within(view).getAllByRole("article")).toHaveLength(5);
});

test("the line is hidden while a session has no subagents", async () => {
  start();
  await act(async () => showView({ kind: "session", id: "c" }));
  await screen.findByRole("region", { name: "Conversation" });
  expect(screen.queryByRole("button", { name: summary })).toBeNull();
  await act(async () => showView({ kind: "session", id: "a" }));
  expect(await screen.findByRole("button", { name: "4 subagents · 2 running" })).toBeTruthy();
});
