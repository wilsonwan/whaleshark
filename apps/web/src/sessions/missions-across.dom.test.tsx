import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { createMachinesStore } from "../machines";
import { currentView, getHistory, renderApp, showView } from "../test/app";
import { machinesConnected } from "../test/connections";
import { fakeMachines, forgeId, localSummary, sshSummary } from "../test/machines";
import { settledCard } from "../test/cards";
import { friends, friendsSource, missionId } from "../test/missions";
import { approvalRequest } from "../test/requests";
import {
  createMockSource,
  type ItemDraft,
  minute,
  needing,
  openItem,
  project,
  session,
} from "../test/sessions";
import { mergedSource } from "./merged-source";
import { commandSource, currentConversation } from "./current";
import type { Session } from "./model";

const title = "First release for friends";
const sidebar = () => within(screen.getByRole("navigation", { name: "Projects" }));
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const view = () => currentView(getHistory());

/** This computer beside Forge, which has the project. */
async function onForge(
  mine: Session[],
  timelines: Record<string, ItemDraft[]> = {},
  createThere = () => friendsSource(),
) {
  const serverId = "22222222-0000-4000-8000-000000000000";
  const rows = [localSummary(), sshSummary(forgeId, "Forge", undefined, { serverId })];
  const machines = fakeMachines(rows);
  const store = createMachinesStore(machines.part);
  const here = createMockSource({ projects: [project("p1")], sessions: mine, timelines });
  let there = createThere();
  const source = mergedSource(store, (row) => (row.id === forgeId ? there : here));
  const stop = store.start();
  onTestFinished(() => {
    stop();
    source.close();
  });
  const { user } = renderApp({ source: source.root });
  await machinesConnected(source.root, 2);
  const reconnect = () => {
    act(() => machines.set([rows[0]!, { ...rows[1]!, active: false }]));
    there = createThere();
    act(() => machines.set(rows));
  };
  return { user, here, there, reconnect };
}

test("a project stays in the sidebar after reconnecting its computer", async () => {
  const { reconnect, there } = await onForge([]);
  expect(await sidebar().findByRole("button", { name: title })).toBeTruthy();
  await act(async () => {
    await there.missions!.call("missions.archive", { id: missionId, archived: true });
  });
  expect(sidebar().queryByRole("button", { name: title })).toBeNull();
  reconnect();
  expect(await sidebar().findByRole("button", { name: title })).toBeTruthy();
});

const stateOf = (source: ReturnType<typeof friendsSource>, session: string) =>
  source.getState()?.sessions.find(({ id }) => id === session)?.state;

test("a project on another computer shows with the sessions of that computer", async () => {
  const { user, there } = await onForge([session("mine")]);
  await user.click(await sidebar().findByRole("button", { name: title }));
  expect(view()).toEqual({ kind: "mission", machine: forgeId, id: missionId });
  const card = await settledCard("Permission for the thread Windows installer");
  await user.click(card.getByRole("button", { name: "Allow" }));
  await waitFor(() => expect(stateOf(there, "windows")).not.toBe("needs-you"));
  await user.click(await screen.findByRole("button", { name: /^Laptop between two networks/ }));
  const thread = "laptop".padEnd(22, "_");
  expect(view()).toEqual({ kind: "mission", machine: forgeId, id: missionId, thread });
  await screen.findByRole("textbox", { name: "Reply in the thread" });
  expect(currentConversation()?.session.id).toBe(`${forgeId}/laptop`);
  await user.click(button("Go back"));
  expect(view()).toEqual({ kind: "mission", machine: forgeId, id: missionId });
});

test("a link to a thread leads to the project of its own computer", async () => {
  const thread = "laptop".padEnd(22, "_");
  const time = Date.now() - 5 * minute;
  const turn = { model: null, effort: null };
  const text = `- [the laptop](thread:${thread})`;
  const reply = { author: "Sample agent", model: null, streaming: false };
  const started = { id: thread, session: "laptop", title: "Thread laptop" };
  const from = { session: "chat" };
  const chat: ItemDraft[] = [
    { id: "x1", kind: "user", time, text: "Go", turn },
    { id: "x2", kind: "agent", time, text, ...reply },
    { id: "x3", kind: "threads", time, act: "started", threads: [started] },
  ];
  const laptop: ItemDraft[] = [
    { id: "x4", kind: "user", time, text: "Repair the laptop.", turn, from },
  ];
  const { user } = await onForge([session("mine")], {}, () => {
    const { sample, mission } = friends();
    const timelines = { ...sample.timelines, chat, laptop };
    return createMockSource({ ...sample, timelines }, { missions: [mission] });
  });
  act(() => showView({ kind: "mission", machine: forgeId, id: missionId }));
  await user.click(await screen.findByRole("button", { name: "the laptop" }));
  expect(view()).toEqual({ kind: "mission", machine: forgeId, id: missionId, thread });
  await user.click(await screen.findByRole("button", { name: "Task from the coordinator" }));
  expect(screen.getByText("Repair the laptop.")).toBeTruthy();
  expect(button(/^Started the thread Laptop/).getAttribute("aria-current")).toBe("true");
});

test("the scheduled work of a project on another computer opens on the page of that computer", async () => {
  const { user, there } = await onForge([session("mine")]);
  await user.click(await sidebar().findByRole("button", { name: title }));
  await user.click(await screen.findByRole("tab", { name: "Scheduled" }));
  const list = within(screen.getByRole("list", { name: "Scheduled work" }));
  await user.click(list.getByRole("button", { name: /^Daily project check, Every 30 minutes, / }));
  const [id] = there.schedules!.snapshot().rows.keys();
  expect(view()).toEqual({ kind: "schedules", machine: forgeId, id });
});

test("what a session of a project started on another computer stays inside, and is answered there", async () => {
  const asked = approvalRequest("network");
  const startedBy = "away-from:22222222-0000-4000-8000-000000000000:laptop";
  const far = { title: "Try the other network", startedBy };
  const { user, here } = await onForge(
    [
      session("mine", { title: "Tidy the desk" }),
      needing("far", "approval", undefined, far, asked),
    ],
    { far: [openItem(asked)] },
  );
  expect(await screen.findByText("Tidy the desk")).toBeTruthy();
  expect(screen.queryByText("Try the other network")).toBeNull();
  await user.click(await sidebar().findByRole("button", { name: title }));
  expect(await screen.findByRole("tab", { name: "Threads, 3 for you" })).toBeTruthy();
  const card = await settledCard("Permission for the thread Laptop between two networks");
  expect(card.getByText("Asked by Try the other network")).toBeTruthy();
  await user.click(card.getByRole("button", { name: "Allow" }));
  await waitFor(() => expect(stateOf(here, "far")).not.toBe("needs-you"));
  expect(await screen.findByRole("tab", { name: "Threads, 2 for you" })).toBeTruthy();
});

test("a new project stays open when its SSH computer is disconnected and reconnected", async () => {
  const remote = sshSummary(forgeId, "Forge");
  const machines = fakeMachines([remote]);
  const store = createMachinesStore(machines.part);
  const computer = () => createMockSource({ projects: [project("p1")], sessions: [] });
  let current = computer();
  const source = mergedSource(store, () => current);
  const stop = store.start();
  onTestFinished(() => {
    stop();
    source.close();
  });
  const { user } = renderApp({ source: source.root });
  await machinesConnected(source.root, 1);
  await user.click(sidebar().getByRole("button", { name: "Projects" }));
  await user.click(await screen.findByRole("button", { name: "New project" }));
  await user.type(screen.getByRole("textbox", { name: "Name" }), "Kite school");
  await user.type(screen.getByRole("textbox", { name: "Goal" }), "Book lessons.");
  act(() => machines.set([{ ...remote, active: false }]));
  await user.click(button("Create project"));
  expect(await screen.findByText(/^Nothing was sent, because .* is not connected\.$/)).toBeTruthy();
  current = computer();
  act(() => machines.set([remote]));
  await machinesConnected(source.root, 1);
  expect(screen.getByDisplayValue("Kite school")).toBeTruthy();
  expect(screen.getByDisplayValue("Book lessons.")).toBeTruthy();
  await user.click(button("Create project"));
  await waitFor(() => expect(current.missions!.snapshot().rows.size).toBe(1));
  expect(await sidebar().findByRole("button", { name: "Kite school" })).toBeTruthy();
});

test("a new project keeps its words when changing computers", async () => {
  const { user } = await onForge([]);
  await user.click(sidebar().getByRole("button", { name: "Projects" }));
  await user.click(await screen.findByRole("button", { name: "New project" }));
  const field = (name: string) => screen.getByRole("textbox", { name });
  await user.type(field("Name"), "Shop");
  await user.type(field("Goal"), "Sell kites");
  await user.click(button("Models, limits and rules"));
  await user.clear(field("Rules"));
  await user.type(field("Rules"), "Ask first");
  await user.click(screen.getByRole("combobox", { name: "Computer" }));
  await user.click(await screen.findByRole("option", { name: "Forge" }));
  for (const value of ["Shop", "Sell kites", "Ask first"])
    expect(screen.getByDisplayValue(value)).toBeTruthy();
  expect(screen.getByText(/^Drop files or folders here, or add them with the plus\./)).toBeTruthy();
});

test("changing computers sends the file to the new computer and drops the folder", async () => {
  const { user, here, there } = await onForge([]);
  const local = vi.spyOn(here.missions!, "call");
  const remote = vi.spyOn(there.missions!, "call");
  await user.click(sidebar().getByRole("button", { name: "Projects" }));
  await user.click(await screen.findByRole("button", { name: "New project" }));
  await user.type(screen.getByRole("textbox", { name: "Name" }), "Tea timer");
  await user.click(button("Add context"));
  await user.click(await screen.findByRole("menuitem", { name: /^Folder/ }));
  await user.click(await screen.findByRole("button", { name: "Choose" }));
  const choice = await screen.findByRole("dialog", { name: "Add a folder" });
  await user.click(within(choice).getByRole("button", { name: "p1" }));
  expect(button("Take out p1")).toBeTruthy();
  const files = [new File(["The colour is teal"], "plan.md")];
  fireEvent.change(screen.getByLabelText("Files to add"), { target: { files } });
  await screen.findByRole("button", { name: "Take out plan.md" });
  await user.click(screen.getByRole("combobox", { name: "Computer" }));
  await user.click(await screen.findByRole("option", { name: "Forge" }));
  expect(button("Take out plan.md")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Take out p1" })).toBeNull();
  await user.click(button("Create project"));
  await waitFor(() =>
    expect(remote).toHaveBeenCalledWith(
      "missions.libraryAdd",
      expect.objectContaining({ path: "plan.md" }),
    ),
  );
  expect(remote).toHaveBeenCalledWith("missions.create", expect.objectContaining({ files: 1 }));
  expect(local.mock.calls.map(([method]) => method)).not.toContain("missions.libraryAdd");
  expect(view()).toMatchObject({ kind: "mission", machine: forgeId });
});

test("opening a project of another computer takes away the mark that a person set", async () => {
  const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  onTestFinished(() => hasFocus.mockRestore());
  const { user, there } = await onForge([session("mine")]);
  const marked = vi.spyOn(there, "markRead");
  const isUnread = () => there.getState()!.sessions.find(({ id }) => id === "chat")!.unread;
  const isListedUnread = () =>
    commandSource()!
      .getState()!
      .sessions.find(({ id }) => id === `${forgeId}/chat`)!.unread;
  await act(async () => {
    await there.markUnread("chat");
  });
  await waitFor(() => expect(isListedUnread()).toBe(true));
  await user.click(await sidebar().findByRole("button", { name: title }));
  await waitFor(() => expect(isUnread()).toBe(false));
  expect(marked.mock.calls.map(([id]) => id)).toEqual(["chat"]);
  await screen.findByRole("textbox", { name: "Message" });
  await act(async () => {
    await there.markUnread("chat");
  });
  act(() => void window.dispatchEvent(new Event("focus")));
  expect(isUnread()).toBe(true);
});
