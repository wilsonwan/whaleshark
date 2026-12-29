import { act, screen, waitFor, within } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import type { Entity } from "@whaleshark/protocol";
import type { MachineSummary } from "../machines";
import { readSavedSetting, writeSavedSetting } from "../saved-settings";
import { hasSentList } from "../sessions";
import { createWorkspace, renderApp } from "../test/app";
import { machinesConnected } from "../test/connections";
import {
  connectedState,
  fakeMachines,
  forgeId,
  localSummary,
  sshState,
  sshSummary,
} from "../test/machines";
import { agent, flush, machine, result, sessionEntity } from "../test/server";
import { day, needing, project, session, sourceOf } from "../test/sessions";
import { chooseShowOnly, followAgentNames, initShowOnly } from "./show-only";

const list = () => screen.getByRole("list", { name: "Sessions" });
const headings = () =>
  within(list())
    .getAllByRole("heading")
    .map((heading) => heading.textContent);
const rows = () =>
  [...list().querySelectorAll<HTMLElement>("[data-row-id]")].map((row) => row.dataset.rowId);
const notice = () => screen.queryByRole("group", { name: "Sessions shown" });
const filter = () => screen.getByRole("button", { name: "Sort and filter" });

const storageKey = "whaleshark.shown-only";
const kept = () => localStorage.getItem(storageKey);
const showAll = () => screen.getByRole("button", { name: "Show all" });
const noMatch = () => screen.queryByText("No session matches.");
const isMarked = () => filter().getAttribute("aria-description") === "Some sessions are hidden";

const harbor = () =>
  sourceOf(
    [project("p1", "harbor"), project("p2", "lantern")],
    [
      session("read", { title: "Write notes" }),
      session("new", { title: "Fix the lamp", project: "p2", unread: true }),
      session("working", { title: "Paint the wall", state: "working" }),
      session("quiet", { title: "Old work", lastActivity: Date.now() - 2 * day }),
      needing("asks", "approval", Date.now(), { title: "Move the boat" }),
    ],
  );

async function openWindow() {
  const { user, unmount } = renderApp({ source: harbor() });
  await user.click(filter());
  const window = within(await screen.findByRole("dialog", { name: "Sort and filter" }));
  const press = (group: string, name: string) =>
    user.click(within(window.getByRole("group", { name: group })).getByRole("button", { name }));
  return { user, window, press, unmount };
}

test("a shared filter name takes the earliest pin of the folders kept apart", async () => {
  const folders = ["Zulu", "Alpha", "Zulu", "Beta"].map((name, i) => ({
    ...project("p" + i, name),
    sharedKey: "folder:" + name,
    apart: true as const,
  }));
  writeSavedSetting("sidebar.pinnedFolders", ["project:p0", "project:p3", "project:p2"]);
  const { user } = renderApp({
    source: sourceOf(
      folders,
      folders.map(({ id }) => session(id, { project: id })),
    ),
  });
  await user.click(filter());
  const group = within(await screen.findByRole("group", { name: "Folders" }));
  expect(group.getAllByRole("button").map((button) => button.textContent)).toEqual([
    "Zulu",
    "Beta",
    "Alpha",
  ]);
});

test("the window arranges the list, and keeps each choice as a setting", async () => {
  const { user, window, press } = await openWindow();
  expect(headings()).toEqual(["Needs you", "Recent"]);
  await press("Group by", "State");
  expect(headings()).toEqual(["Needs you", "Working", "New", "Recent"]);
  const first = window.getByRole("switch", { name: "Needs you first" });
  expect(first.getAttribute("aria-checked")).toBe("true");
  expect(first.hasAttribute("data-disabled")).toBe(true);
  await press("Group by", "Nothing");
  await user.click(first);
  expect(headings()).toEqual(["Recent"]);
  expect(rows()).toHaveLength(4);
  await press("Fold away when quiet for", "Never");
  await press("Sort by", "Name");
  expect(rows()).toEqual(["new", "asks", "quiet", "working", "read"]);
  expect({
    grouping: readSavedSetting("sidebar.grouping"),
    sort: readSavedSetting("sidebar.sort"),
    foldAfter: readSavedSetting("sidebar.foldAfter"),
    first: readSavedSetting("sidebar.needsYouFirst"),
  }).toEqual({ grouping: "none", sort: "name", foldAfter: "never", first: false });
});

test("a limit is said above the list and on the button, is kept for the next start, and ends from the line", async () => {
  const { user, press, unmount } = await openWindow();
  const every = ["asks", "new", "working", "read"];
  expect(new Set(rows())).toEqual(new Set(every));
  expect(notice()).toBeNull();
  expect(kept()).toBeNull();
  await press("Folders", "lantern");
  await user.click(screen.getByRole("switch", { name: "Unread and waiting" }));
  const isLimited = () => {
    expect(notice()!.textContent).toContain("Only lantern, unread and waiting");
    expect(rows()).toEqual(["asks", "new"]);
    expect(isMarked()).toBe(true);
  };
  isLimited();
  unmount();
  const next = renderApp({ source: harbor() });
  isLimited();
  await next.user.click(showAll());
  await waitFor(() => expect(notice()).toBeNull());
  expect(new Set(rows())).toEqual(new Set(every));
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Search" }));
  expect(kept()).toBeNull();
  next.unmount();
  renderApp({ source: harbor() });
  expect(notice()).toBeNull();
  expect(isMarked()).toBe(false);
  expect(new Set(rows())).toEqual(new Set(every));
});

test.each([
  ["no JSON", "{lantern"],
  ["another kind of value", '"lantern"'],
  [
    "a wrong part",
    '{"projects":["lantern"],"computers":[],"agents":["Sample agent"],"waiting":false}',
  ],
  [
    "a wrong place of an agent",
    '{"projects":["lantern"],"computers":[],"agents":[{"name":"Sample agent","of":[["local"]]}],"waiting":false}',
  ],
  ["a missing part", '{"projects":["lantern"],"computers":[],"agents":[]}'],
])("a kept limit with %s counts as none", (_, text) => {
  localStorage.setItem(storageKey, text);
  renderApp({ source: harbor() });
  expect(notice()).toBeNull();
  expect(rows()).toHaveLength(4);
});

test("without storage the limit holds until the window closes", async () => {
  const refuse = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("full", "QuotaExceededError");
  });
  try {
    const { press } = await openWindow();
    await press("Folders", "lantern");
    expect(rows()).toEqual(["asks", "new"]);
    expect(kept()).toBeNull();
  } finally {
    refuse.mockRestore();
  }
});

test("a window that follows a new name leaves the later choice of another window alone", () => {
  const row = session("one", { agentName: "Day shift" });
  chooseShowOnly({ agents: new Set(["Day shift"]) });
  followAgentNames([row]);
  const later = '{"projects":["harbor"],"computers":[],"agents":[],"waiting":false}';
  localStorage.setItem(storageKey, later);
  followAgentNames([{ ...row, agentName: "Night shift" }]);
  expect(kept()).toBe(later);
  chooseShowOnly({ projects: new Set(["lantern"]) });
  expect(JSON.parse(kept()!)).toEqual({
    projects: ["lantern"],
    computers: [],
    agents: [{ name: "Night shift", of: [["local", "sample-ready"]] }],
    waiting: false,
  });
});

test("Show all also ends the switch to one computer, and nothing is kept of either", async () => {
  const workspace = createWorkspace({});
  const { user, unmount } = renderApp({ workspace });
  await machinesConnected(workspace.source, 2);
  await user.click(filter());
  await user.click(await screen.findByRole("switch", { name: "Unread and waiting" }));
  await user.keyboard("{Escape}");
  act(() => workspace.store!.desktop.choose("local"));
  await waitFor(() =>
    expect(notice()?.textContent).toContain("Only workstation, unread and waiting"),
  );
  expect(kept()).not.toBeNull();
  await user.click(showAll());
  await waitFor(() => expect(notice()).toBeNull());
  expect(workspace.source.getState()!.filter).toBeNull();
  expect(kept()).toBeNull();
  unmount();
  renderApp({ workspace: createWorkspace({}) });
  expect(notice()).toBeNull();
});

const forge = () => sshSummary(forgeId, "Forge", connected(forgeId));
const connected = (id: string) => sshState(id, connectedState(1)) as never;

/** Opens the app with these computers. None has sent anything yet. */
async function startWith(...first: MachineSummary[]) {
  const machines = fakeMachines(first);
  let answer!: (all: MachineSummary[]) => void;
  const list = new Promise<MachineSummary[]>((resolve) => (answer = resolve));
  machines.part.list = () => list;
  const desktop = { machines: machines.part };
  const workspace = createWorkspace(desktop);
  const { user } = renderApp({ workspace, desktop });
  return {
    user,
    /** The app learns its list of connections. */
    knowConnections: () =>
      act(async () => {
        answer(first);
        await flush();
      }),
    async sendList(id: string, ...entities: Entity[]) {
      machines.fake(id).subscribed(1, {
        epoch: "e",
        seq: 2,
        reset: true,
        entities: [machine(id, 1), ...entities],
      });
      await waitFor(() => {
        const row = workspace.source.getState()!.machines.find((shown) => shown.id === id)!;
        expect(hasSentList(row.connection)).toBe(true);
      });
    },
    async sendAgents(id: string, name: string) {
      machines.fake(id).replyTo("agents.list", result({ agents: [agent("fake", name)] }));
      await waitFor(() =>
        expect(
          workspace.source
            .getState()!
            .sessions.filter((row) => row.machine === id)
            .map((row) => row.agentName),
        ).toEqual([name]),
      );
    },
  };
}

const folder = (id: string, name: string) =>
  ({ kind: "project", id, seq: 1, data: { name, path: `/code/${name}` } }) as Entity;

async function startWithChosenAgent() {
  localStorage.setItem(
    storageKey,
    JSON.stringify({
      projects: [],
      computers: [],
      agents: [{ name: "Day shift", of: [["local", "fake"]] }],
      waiting: false,
    }),
  );
  const app = await startWith(localSummary(), forge());
  await app.knowConnections();
  await app.sendList("local", folder("p1", "harbor"), sessionEntity("here", 2));
  await app.sendList(forgeId, folder("p1", "harbor"), sessionEntity("there", 2));
  expect(rows()).toEqual(["local/here"]);
  expect(notice()!.textContent).toContain("Only Day shift");
  return app;
}

test("an agent that got a new name while the app was closed keeps its choice", async () => {
  const app = await startWithChosenAgent();
  await app.sendAgents(forgeId, "Another agent");
  await app.sendAgents("local", "Night shift");
  expect(rows()).toEqual(["local/here"]);
  expect(notice()!.textContent).toContain("Only Night shift");
  expect(JSON.parse(kept()!).agents).toEqual([{ name: "Night shift", of: [["local", "fake"]] }]);
});

test.each(["local", forgeId])("follows the agent id when %s replies first", async (first) => {
  const app = await startWithChosenAgent();
  if (first === forgeId) await app.sendAgents(forgeId, "Day shift");
  await app.sendAgents("local", "fake");
  await waitFor(() => expect(notice()!.textContent).toContain("Only fake"));
  expect(rows()).toEqual(["local/here"]);
  if (first === "local") await app.sendAgents(forgeId, "Day shift");
  expect(rows()).toEqual(["local/here"]);
  expect(JSON.parse(kept()!).agents).toEqual([{ name: "fake", of: [["local", "fake"]] }]);
});

test("a chosen agent can take the name of another chosen agent that is still offline", async () => {
  const laptop = session("here", { agentName: "Day shift" });
  const office = session("away", { machine: "office", agentName: "Night shift" });
  initShowOnly();
  chooseShowOnly({ agents: new Set(["Day shift", "Night shift"]) }, [laptop, office]);
  const source = sourceOf([project("p1")], [laptop, session("other", { agent: "sample-careful" })]);
  const rename = (name: string) =>
    source.updateSettings({ agentDetails: { [laptop.agent]: { name } } });
  await rename("Day shift");
  const { user } = renderApp({ source });
  expect(notice()!.textContent).toContain("Only Day shift, Night shift");
  await act(() => rename("Night shift"));
  expect(notice()!.textContent).toContain("Only Night shift");
  expect(rows()).toEqual(["here"]);
  expect(JSON.parse(kept()!).agents).toEqual([
    {
      name: "Night shift",
      of: [
        ["local", laptop.agent],
        ["office", office.agent],
      ],
    },
  ]);
  await user.click(filter());
  const agents = within(await screen.findByRole("group", { name: "Agents" }));
  await user.click(agents.getByRole("button", { name: "Night shift" }));
  expect(notice()).toBeNull();
  expect(kept()).toBeNull();
  expect(new Set(rows())).toEqual(new Set(["here", "other"]));
});

test("an agent already named by its id at startup keeps its choice", async () => {
  const row = session("one");
  chooseShowOnly({ agents: new Set([row.agentName]) });
  followAgentNames([row]);
  const source = sourceOf([project("p1")], [row]);
  await source.updateSettings({ agentDetails: { [row.agent]: { name: row.agent } } });
  renderApp({ source });
  expect(notice()!.textContent).toContain("Only sample-ready");
  expect(rows()).toEqual(["one"]);
});

test("choosing an agent before its name arrives follows that agent", async () => {
  const app = await startWith(localSummary(), forge());
  await app.knowConnections();
  await app.sendList("local", folder("p1", "harbor"), sessionEntity("here", 2));
  await app.sendList(forgeId, folder("p1", "harbor"), sessionEntity("away", 2, { agent: "other" }));
  await app.user.click(filter());
  const agents = within(await screen.findByRole("group", { name: "Agents" }));
  await app.user.click(agents.getByRole("button", { name: "fake" }));
  expect(rows()).toEqual(["local/here"]);
  await app.sendAgents("local", "Day shift");
  expect(notice()!.textContent).toContain("Only Day shift");
  expect(rows()).toEqual(["local/here"]);
});

test("a removed computer drops out once the connections are known, and not before", async () => {
  const computers = [forgeId, "ba9876543210"];
  const text = JSON.stringify({ projects: [], computers, agents: [], waiting: false });
  localStorage.setItem(storageKey, text);
  const app = await startWith(localSummary(), forge());
  expect(notice()).not.toBeNull();
  expect(kept()).toBe(text);
  await app.knowConnections();
  expect(notice()!.textContent).toContain("Only Forge");
  expect(notice()!.textContent).not.toContain("another computer");
  expect(JSON.parse(kept()!).computers).toEqual([forgeId]);
});

test("the limit ends with the only computer it was for", async () => {
  const kept = { projects: [], computers: [forgeId], agents: [], waiting: false };
  localStorage.setItem(storageKey, JSON.stringify(kept));
  const app = await startWith(localSummary());
  await app.knowConnections();
  await app.sendList("local", folder("p1", "harbor"), sessionEntity("here", 2));
  expect(notice()).toBeNull();
  expect(rows()).toEqual(["local/here"]);
  expect(localStorage.getItem(storageKey)).toBeNull();
});

test("a folder that nobody lists yet can be taken back, and nothing is said of matches before a list has come", async () => {
  const limit = { projects: ["harbor", "lantern"], computers: [], agents: [], waiting: false };
  localStorage.setItem(storageKey, JSON.stringify(limit));
  const app = await startWith(localSummary(), forge());
  expect(noMatch()).toBeNull();
  await app.knowConnections();
  expect(notice()!.textContent).toContain("Only harbor, lantern");
  expect(isMarked()).toBe(true);
  expect(noMatch()).toBeNull();
  await app.user.click(filter());
  const folders = within(await screen.findByRole("group", { name: "Folders" }));
  const chosen = folders.getByRole("button", { name: "lantern" });
  expect(chosen.getAttribute("aria-pressed")).toBe("true");
  await app.user.click(chosen);
  expect(notice()!.textContent).toContain("Only harbor");
  expect(JSON.parse(kept()!).projects).toEqual(["harbor"]);
  await app.sendList("local", folder("p1", "garden"), sessionEntity("here", 2));
  expect(noMatch()).not.toBeNull();
  await app.sendList(forgeId, folder("p1", "harbor"), sessionEntity("there", 2));
  expect(noMatch()).toBeNull();
  expect(rows()).toEqual([`${forgeId}/there`]);
});

test("a chosen agent keeps its choice under a new name, and one without sessions can be taken back", async () => {
  const source = sourceOf(
    [project("p1", "harbor")],
    [
      session("one", { agent: "sample-ready", title: "One" }),
      session("two", { agent: "sample-careful", title: "Two" }),
    ],
  );
  const { user } = renderApp({ source });
  await user.click(filter());
  const agents = within(await screen.findByRole("group", { name: "Agents" }));
  await user.click(agents.getByRole("button", { name: "Sample agent" }));
  expect(rows()).toEqual(["one"]);
  await act(() =>
    source.updateSettings({ agentDetails: { "sample-ready": { name: "Night shift" } } }),
  );
  expect(rows()).toEqual(["one"]);
  expect(notice()!.textContent).toContain("Only Night shift");
  const chosen = agents.getByRole("button", { name: "Night shift" });
  expect(chosen.getAttribute("aria-pressed")).toBe("true");
  await act(() => source.archive("one"));
  await waitFor(() => expect(screen.getByText("No session matches.")).toBeTruthy());
  await user.click(agents.getByRole("button", { name: "Night shift" }));
  expect(rows()).toEqual(["two"]);
});
