import { act, screen, waitFor, within } from "@testing-library/react";
import { expect, onTestFinished, test } from "vite-plus/test";
import { createMachinesStore } from "../machines";
import { currentView, getHistory, renderApp } from "../test/app";
import { machinesConnected } from "../test/connections";
import { fakeMachines, forgeId, localSummary, sshSummary } from "../test/machines";
import { friendsSource, missionId } from "../test/missions";
import { approvalRequest } from "../test/requests";
import {
  createMockSource,
  type ItemDraft,
  needing,
  openItem,
  project,
  session,
} from "../test/sessions";
import { mergedSource } from "./merged-source";
import { currentConversation } from "./current";
import type { Session } from "./model";

const title = "First release for friends";
const sidebar = () => within(screen.getByRole("navigation", { name: "Projects" }));
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const view = () => currentView(getHistory());

/** This computer beside Forge, which has the project. */
async function onForge(mine: Session[], timelines: Record<string, ItemDraft[]> = {}) {
  const serverId = "22222222-0000-4000-8000-000000000000";
  const rows = [localSummary(), sshSummary(forgeId, "Forge", undefined, { serverId })];
  const machines = fakeMachines(rows);
  const store = createMachinesStore(machines.part);
  const here = createMockSource({ projects: [project("p1")], sessions: mine, timelines });
  let there = friendsSource();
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
    there = friendsSource();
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
  await user.click(await screen.findByRole("button", { name: "Allow" }));
  await waitFor(() => expect(stateOf(there, "windows")).not.toBe("needs-you"));
  await user.click(await screen.findByRole("button", { name: /^Laptop between two networks/ }));
  const thread = "laptop".padEnd(22, "_");
  expect(view()).toEqual({ kind: "mission", machine: forgeId, id: missionId, thread });
  await screen.findByRole("textbox", { name: "Reply in the thread" });
  expect(currentConversation()?.session.id).toBe(`${forgeId}/laptop`);
  await user.click(button("Go back"));
  expect(view()).toEqual({ kind: "mission", machine: forgeId, id: missionId });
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
  const way = { name: /^Try the other network · waiting/ };
  await user.click(await screen.findByRole("button", way));
  expect(view()).toEqual({ kind: "session", id: "local/far" });
  await user.click(button("Go back"));
  expect(view()).toEqual({ kind: "mission", machine: forgeId, id: missionId });
  const row = (await screen.findByRole("button", way)).closest("li")!;
  await user.click(await within(row).findByRole("button", { name: "Allow" }));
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
  await user.type(screen.getByRole("textbox", { name: "Title" }), "Kite school");
  await user.type(screen.getByRole("textbox", { name: "Goal" }), "Book lessons.");
  act(() => machines.set([{ ...remote, active: false }]));
  expect(button("Start").hasAttribute("disabled")).toBe(true);
  current = computer();
  act(() => machines.set([remote]));
  await machinesConnected(source.root, 1);
  expect(screen.getByDisplayValue("Kite school")).toBeTruthy();
  expect(screen.getByDisplayValue("Book lessons.")).toBeTruthy();
  await user.click(button("Start"));
  await waitFor(() => expect(current.missions!.snapshot().rows.size).toBe(1));
  expect(await sidebar().findByRole("button", { name: "Kite school" })).toBeTruthy();
});

test("a new project keeps its words when changing computers", async () => {
  const { user } = await onForge([]);
  await user.click(sidebar().getByRole("button", { name: "Projects" }));
  await user.click(await screen.findByRole("button", { name: "New project" }));
  const field = (name: string) => screen.getByRole("textbox", { name });
  await user.type(field("Title"), "Shop");
  await user.type(field("Goal"), "Sell kites");
  await user.click(button("Models, limits and rules"));
  await user.clear(field("Rules"));
  await user.type(field("Rules"), "Ask first");
  await user.click(screen.getByRole("combobox", { name: "Computer" }));
  await user.click(await screen.findByRole("option", { name: "Forge" }));
  for (const value of ["Shop", "Sell kites", "Ask first"])
    expect(screen.getByDisplayValue(value)).toBeTruthy();
  await user.click(button("Start"));
  expect(await screen.findByText("Choose a folder to work in.")).toBeTruthy();
});
