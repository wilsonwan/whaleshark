import { writeSavedSetting } from "../saved-settings";
import { act, fireEvent, screen, within } from "@testing-library/react";
import { expect, test } from "vite-plus/test";
import { renderApp } from "../test/app";
import { connectedState } from "../test/server";
import { needing, project, session, T0 } from "../test/sessions";
import { pageSize, userItem } from "../test/timeline";
import type { SubagentItem } from "../timeline";
import { startersAcross } from "./across";
import type { SourceMachine } from "./data";
import { createMockSource, type ItemDraft } from "./mock";
import type { Session } from "./model";
import { families, listFamilies, treeLines } from "./subagents";
import { translated } from "./whole-id";

const [lampId, deskId] = ["1", "2"].map((n) => `${n.repeat(8)}-0000-4000-8000-000000000000`) as [
  string,
  string,
];
const lamp = "local";
const desk = "0123456789ab";
const machine = (id: string, name: string, serverId: string, live = true): SourceMachine => ({
  id,
  serverId,
  name,
  kind: id === lamp ? "local" : "ssh",
  active: true,
  connection: {
    source: "server",
    state: live
      ? connectedState(1)
      : { state: "disconnected", socket: "", machine: id, reason: null },
    machine: name,
    live,
    tooOld: false,
  } as SourceMachine["connection"],
  settings: null,
  archivedCount: 0,
});

const machines = [machine(lamp, "Lamp", lampId), machine(desk, "Desk", deskId)];
const away = (computer: string, id: string) => `away-from:${computer}:${id}`;

test("a session that another computer started stands below its starter in lists only", () => {
  const withStarter = startersAcross();
  const starter = translated(lamp).session(session("a"));
  const raw = translated(desk).session(session("b", { startedBy: away(lampId, "a") }));
  const child = withStarter(raw, machines);
  expect(child).toMatchObject({ startedBy: `${lamp}/a`, startedOn: lamp });
  expect(withStarter(raw, machines)).toBe(child);
  const below = translated(desk).session(session("c", { parent: "b" }));
  const rows: Session[] = [starter, child, below];
  const depths = treeLines(rows, listFamilies(rows), new Set([starter.id, child.id]), null);
  expect(depths.map(({ depth, row }) => [depth, row?.id])).toEqual([
    [0, starter.id],
    [1, child.id],
    [2, below.id],
  ]);
  expect(families(rows).descendants.get(starter.id)).toBeUndefined();

  const alone = [child, below];
  expect(
    treeLines(alone, listFamilies(alone), new Set(), null).map(({ depth, row }) => [
      depth,
      row?.id,
    ]),
  ).toEqual([[0, child.id]]);
});

test("a starter on a computer that this app does not know is left as it is", () => {
  const row = translated(desk).session(session("b", { startedBy: away(lampId, "a") }));
  expect(startersAcross()(row, [machine(desk, "Desk", deskId)])).toBe(row);
  const own = translated(desk).session(session("b", { startedBy: "a" }));
  expect(startersAcross()(own, machines)).toBe(own);
});

const run = (id: string, change: Partial<SubagentItem> = {}): SubagentItem => ({
  id,
  kind: "subagent",
  seq: 1,
  rev: 1,
  time: T0,
  name: "Build the app",
  description: "claudecode",
  status: "running",
  progress: null,
  result: null,
  resultCut: false,
  duration: null,
  depth: 1,
  on: { computer: deskId, name: "Desk", session: "b" },
  ...change,
});

test("a local run and its child share the same machine prefix", () => {
  const machine = translated(lamp);
  const child = machine.session(session("b", { parent: "a" }));
  expect(machine.item(run("run", { on: undefined, child: "b" }))).toMatchObject({
    id: "run",
    child: child.id,
  });
});

function start({
  duplicate = false,
  isLive = true,
  items = [run("r1")],
}: { duplicate?: boolean; isLive?: boolean; items?: ItemDraft[] } = {}) {
  const starter = session(`${lamp}/a`, { machine: lamp, title: "Plan it", state: "done" });
  const child = needing(`${desk}/b`, "approval", 10, {
    machine: desk,
    title: "Build the app",
    startedBy: starter.id,
    startedOn: lamp,
  });
  const source = createMockSource({
    projects: [project("p1")],
    sessions: [starter, child],
    timelines: { [starter.id]: items },
  });
  const rows = [machine(lamp, "Lamp", lampId), machine(desk, "Desk", deskId, isLive)];
  if (duplicate) rows.unshift(machine("abcdefabcdef", "Old link", deskId, false));
  const read = source.getState;
  let last = { ...read()!, machines: rows };
  source.getState = () => {
    const now = read()!;
    if (now.sessions !== last.sessions) last = { ...now, machines: rows };
    return last;
  };
  return { ...renderApp({ source }), source, starter, child };
}

const row = (title: string) => {
  const list = screen.getByRole("list", { name: "Sessions" });
  return within(list).getByRole("button", { name: new RegExp(`^${title},`) });
};

test("a working session started on another computer leaves restart available", async () => {
  const { user, source, child } = start({ items: [] });
  act(() => source.put({ sessions: [{ ...child, state: "working", request: undefined }] }));
  await user.click(row("Plan it"));
  expect(within(row("Build the app")).getByText("Desk")).toBeTruthy();
  await user.click(await screen.findByRole("button", { name: "Session menu" }));
  const restart = await screen.findByRole("menuitem", { name: /Restart agent/ });
  expect(restart.getAttribute("aria-disabled")).not.toBe("true");
  await user.click(restart);
  expect(await screen.findByText(/Your next message will restart the agent/)).toBeTruthy();
});

test.each(["list", "offline list", "conversation", "summary", "outside loaded history"])(
  "restart follows the owning computer’s remote subagent report (%s)",
  async (place) => {
    const older = place === "outside loaded history";
    const newer = older ? 550 : place === "summary" ? pageSize : 0;
    const items = [run("r1"), ...Array.from({ length: newer }, (_, i) => userItem(i + 2))];
    const { user, source, starter, child } = start({ items, isLive: place !== "offline list" });
    if (place === "conversation" || place === "summary")
      act(() => source.remove({ sessions: [child.id] }));
    if (older) act(() => source.put({ sessions: [{ ...starter, hasRunningSubagents: true }] }));
    if (place === "offline list" || older)
      act(() => source.put({ sessions: [{ ...child, state: "working", request: undefined }] }));
    await user.click(row("Plan it"));
    if (older) {
      expect(within(row("Build the app")).getByText("Desk")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Build the app, Running" })).toBeNull();
      expect(screen.queryByRole("button", { name: "1 running" })).toBeNull();
    }
    if (place === "offline list")
      expect(within(row("Build the app")).getByTitle("Desk is not connected")).toBeTruthy();
    if (place === "summary") {
      await screen.findByRole("button", { name: "Build the app, Running" });
      expect(screen.queryByRole("button", { name: "1 running" })).toBeNull();
    }
    await user.click(await screen.findByRole("button", { name: "Session menu" }));
    const name = /Restart agent.*Wait for subagents to finish/;
    const item = await screen.findByRole("menuitem", { name: /Restart agent/ });
    expect(item.getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByRole("menuitem", { name })).toBe(item);
    await user.keyboard("{Escape}");
    await user.keyboard("{Control>}k{/Control}");
    await user.type(await screen.findByRole("combobox"), ">restart agent");
    const option = await screen.findByRole("option", { name });
    expect(option.getAttribute("aria-disabled")).toBe("true");
    if (place === "list" || older) {
      act(() => source.put({ sessions: [{ ...child, state: "done", request: undefined }] }));
      expect(screen.getByRole("option", { name }).getAttribute("aria-disabled")).toBe("true");
    }
    act(() => {
      if (older) source.put({ sessions: [starter] });
      else source.write(starter.id, run("r1", { status: "done", duration: 20 }));
    });
    const ready = await screen.findByRole("option", { name: "Restart agent" });
    expect(ready.getAttribute("aria-disabled")).not.toBe("true");
    await user.click(ready);
    expect(await screen.findByText(/Your next message will restart the agent/)).toBeTruthy();
  },
);

test("with two connections the starter follows the live one", () => {
  const child = translated(lamp).session(session("a", { startedBy: away(deskId, "b") }));
  const rows = [machine("abcdefabcdef", "Old link", deskId, false), machine(desk, "Desk", deskId)];
  expect(startersAcross()(child, rows).startedBy).toBe(desk + "/b");
});

test.each([false, true])(
  "the live connection opens and stops the subagent with an earlier offline connection: %s",
  async (duplicate) => {
    start({ duplicate });
    expect(screen.getByRole("button", { name: "A subagent needs you: Approval" })).toBeTruthy();
    await act(async () => fireEvent.click(row("Plan it")));
    expect(within(row("Build the app")).getByText("Desk")).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "1 running" }));
    const listed = await screen.findByRole("dialog", { name: "Running in the background" });
    expect(within(listed).getByRole("button", { name: "Build the app" })).toBeTruthy();
    expect(within(listed).getByRole("button", { name: "Stop Build the app" })).toBeTruthy();
    const line = await screen.findByRole("button", { name: /^Build the app Desk/ });
    await act(async () => fireEvent.click(line));
    expect(row("Build the app").getAttribute("aria-current")).toBe("page");
  },
);

test("a computer that is away says so in both places, without a way to stop there", async () => {
  start({ isLive: false });
  await act(async () => fireEvent.click(row("Plan it")));
  expect(within(row("Build the app")).getByTitle("Desk is not connected")).toBeTruthy();
  expect(await screen.findByText("Desk is away")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Stop Build the app" })).toBeNull();
});

test("only duplicate titles on different computers need the computer outside machine groups", () => {
  const { source } = start();
  act(() =>
    source.put({
      sessions: [
        session("one", { machine: lamp, title: "Build" }),
        session("two", { machine: desk, title: "Build" }),
        session("three", { machine: lamp, title: "Read" }),
        session("four", { machine: lamp, title: "Read" }),
      ],
    }),
  );
  const labels = () =>
    [...document.querySelectorAll('[data-computer="connected"]')]
      .map((node) => node.textContent)
      .sort();
  expect(labels()).toEqual(["Desk", "Lamp"]);
  act(() => writeSavedSetting("sidebar.grouping", "machine"));
  expect(labels()).toEqual([]);
});

test("a report of a session on another computer names it and opens it there", async () => {
  const text = 'Session "Build the app" (b) on Desk ended its turn: done.';
  const from = { session: `${lamp}/away-for:${deskId}:b` };
  start({ items: [{ id: "u1", kind: "user", time: T0, from, text }] });
  await act(async () => fireEvent.click(row("Plan it")));
  const message = await screen.findByRole("article", { name: /^Message from Build the app/ });
  const open = within(message).getByRole("button", { name: /^Open session Build the app/ });
  await act(async () => fireEvent.click(open));
  expect(row("Build the app").getAttribute("aria-current")).toBe("page");
});
