import { settingsEntityId, type Entity } from "@whaleshark/protocol";
import { act, screen, waitFor, within } from "@testing-library/react";
import { expect, test } from "vite-plus/test";
import { createWorkspace } from "../machines/workspace";
import { ready } from "../sessions/merged-source";
import { sampleSettings } from "../sessions/mock";
import {
  openAddProject,
  openSettings,
  openWordList,
  showAddedProject,
  type SettingsPage,
} from "../shell/overlays";
import { renderApp } from "../test/app";
import { fakeMachines, forgeId, localSummary, sshState, sshSummary } from "../test/machines";
import { agent, connectedState, fakeServer, result } from "../test/server";

type Settings = Record<string, unknown>;
const base = { ...sampleSettings, defaultPermissionMode: "ask", branchPrefix: "ws/" };

const entities = (seq: number, name: string, settings: Settings): Entity[] => [
  { kind: "machine", id: "m", seq, data: { name } },
  { kind: "settings", id: settingsEntityId, seq, data: settings } as unknown as Entity,
];

async function start({ desk = {} as Settings, harbor = {} as Settings | null, off = false } = {}) {
  const local = localSummary(connectedState(1), { name: "desk" });
  const state = off
    ? sshState(forgeId, { state: "unavailable", message: "Gone", connectedBefore: true })
    : connectedState(1, "1", [], forgeId);
  const remote = sshSummary(forgeId, "harbor", undefined, { state });
  const machines = fakeMachines(harbor ? [local, remote] : [local]);
  const a = fakeServer(local.state, true);
  const b = fakeServer(state, true);
  machines.part.server = (id) => (id === "local" ? a.server : b.server);
  const desktop = { machines: machines.part, server: a.server };
  const workspace = createWorkspace(desktop);
  const { user } = renderApp({ workspace, desktop });
  const live = harbor && !off ? [a, b] : [a];
  await waitFor(() => {
    for (const fake of live) expect(fake.waiting()).toContain("directory.subscribe");
  });
  await act(async () => {
    const directory = { epoch: "e", seq: 1, reset: true };
    a.subscribed(1, { ...directory, entities: entities(1, "desk", { ...base, ...desk }) });
    if (!off && harbor)
      b.subscribed(1, { ...directory, entities: entities(1, "harbor", { ...base, ...harbor }) });
  });
  await waitFor(() =>
    expect(
      workspace.source.getState()?.machines.filter((row) => ready(row.connection)),
    ).toHaveLength(live.length),
  );
  return { user, a, b, source: workspace.source };
}

type User = Awaited<ReturnType<typeof start>>["user"];
type Fake = ReturnType<typeof fakeServer>;

const updates = (fake: Fake) =>
  fake.requests.filter((request) => request.method === "settings.update").map((r) => r.params);

async function page(name: SettingsPage, title: string) {
  act(() => openSettings(name));
  return within(await screen.findByRole("dialog", { name: title }));
}

const scopes = () => screen.getAllByRole("combobox", { name: "Applies to" });

async function choose(user: User, name: string) {
  await user.click(scopes()[0]!);
  await user.click(await screen.findByRole("option", { name }));
}

const mode = () => screen.getByRole("combobox", { name: "Default permission mode" });
const limit = () => screen.getByRole("switch", { name: "Continue after the limit resets" });

async function chooseMode(user: User, name: string) {
  await user.click(mode());
  await user.click(await screen.findByRole("option", { name }));
}

const refused = { outcome: "error", code: "refused", message: "Not allowed here" } as const;

test("a change for all goes once to each server, and the row saves until all answered", async () => {
  const { user, a, b } = await start();
  await page("sessions", "Sessions");
  expect(scopes()[0]!.textContent).toBe("All connections");
  await chooseMode(user, "Auto");
  expect([updates(a), updates(b)]).toEqual([
    [{ defaultPermissionMode: "auto" }],
    [{ defaultPermissionMode: "auto" }],
  ]);
  await act(async () => a.replyTo("settings.update", result({})));
  expect(screen.getByText("Saving…")).toBeTruthy();
  expect(mode().hasAttribute("disabled")).toBe(true);
  await act(async () => b.replyTo("settings.update", result({})));
  await waitFor(() => expect(mode().hasAttribute("disabled")).toBe(false));
  expect(screen.queryByText("Saving…")).toBeNull();
});

test("a change for one connection goes to no other, and the choice stays across pages", async () => {
  const { user, a, b } = await start();
  await page("sessions", "Sessions");
  await choose(user, "harbor");
  await waitFor(() => expect(scopes()[0]).toBe(document.activeElement));
  await user.click(limit());
  expect([updates(a), updates(b)]).toEqual([[], [{ continueAfterLimit: true }]]);
  await page("agent-tools", "Agent Tools");
  expect(scopes()[0]!.textContent).toBe("harbor");
});

test("opening every page and changing the choice writes nothing", async () => {
  const { user, a, b } = await start({ harbor: { branchPrefix: "hb/" } });
  for (const [name, title] of [
    ["sessions", "Sessions"],
    ["worktrees", "Worktrees"],
    ["agent-tools", "Agent Tools"],
    ["projects", "Projects"],
    ["connections", "Connections"],
  ] as const) {
    await page(name, title);
    await choose(user, "harbor");
    await choose(user, "All connections");
  }
  expect([updates(a), updates(b)]).toEqual([[], []]);
});

test("values that differ show as mixed with each value named", async () => {
  const { user, a, b } = await start({
    desk: { continueAfterLimit: true },
    harbor: { defaultPermissionMode: "auto", worktreeIdleDays: 30, branchPrefix: "" },
  });
  await page("sessions", "Sessions");
  expect(mode().textContent).toBe("Mixed");
  expect(screen.getByText("desk: Ask for everything · harbor: Auto")).toBeTruthy();
  const mixed = screen.getByRole("checkbox", { name: "Continue after the limit resets" });
  expect(mixed.getAttribute("aria-checked")).toBe("mixed");
  await user.click(mixed);
  expect([updates(a), updates(b)]).toEqual([
    [{ continueAfterLimit: true }],
    [{ continueAfterLimit: true }],
  ]);

  const worktrees = await page("worktrees", "Worktrees");
  const field = (name: string) => worktrees.getByRole<HTMLInputElement>("textbox", { name });
  const days = field("Propose worktrees not used for");
  expect([days.value, days.placeholder]).toEqual(["", "Mixed"]);
  expect(worktrees.getByText("desk: ws/ · harbor: No prefix")).toBeTruthy();
  const prefix = field("Branch name prefix");
  await user.type(prefix, "x");
  await user.clear(prefix);
  await user.tab();
  expect(updates(a)).toHaveLength(1);
  await user.type(days, "21");
  await user.tab();
  expect([updates(a).at(-1), updates(b).at(-1)]).toEqual([
    { worktreeIdleDays: 21 },
    { worktreeIdleDays: 21 },
  ]);
});

const naming = () => screen.getByRole("combobox", { name: "Branch names" });

async function chooseNaming(user: User, name: string) {
  await user.click(naming());
  await user.click(await screen.findByRole("option", { name }));
}

test("branch names that differ show as mixed without a field, and one choice goes to each server", async () => {
  const { user, a, b } = await start({ harbor: { branchNaming: "semantic" } });
  const worktrees = await page("worktrees", "Worktrees");
  expect(naming().textContent).toBe("Mixed");
  expect(worktrees.getByText("desk: Static prefix · harbor: Semantic prefix")).toBeTruthy();
  expect(worktrees.queryByRole("textbox", { name: /Branch name/ })).toBeNull();
  await chooseNaming(user, "Custom instructions");
  expect([updates(a), updates(b)]).toEqual([
    [{ branchNaming: "custom" }],
    [{ branchNaming: "custom" }],
  ]);
});

test("a server without the choice of branch names keeps only its prefix", async () => {
  const { user } = await start({
    harbor: { branchNaming: undefined, branchInstructions: undefined, branchPrefix: "hb/" },
  });
  const worktrees = await page("worktrees", "Worktrees");
  expect(naming().textContent).toBe("Static prefix");
  expect(
    worktrees.getByText("The server on harbor is too old for this setting, so it is left out."),
  ).toBeTruthy();
  await choose(user, "harbor");
  expect(screen.queryByRole("combobox", { name: "Branch names" })).toBeNull();
  expect(
    worktrees.getByRole<HTMLInputElement>("textbox", { name: "Branch name prefix" }).value,
  ).toBe("hb/");
});

test("one refusal is named, the other server keeps the change, and nothing is sent again", async () => {
  const { user, a, b } = await start();
  await page("sessions", "Sessions");
  await chooseMode(user, "Auto");
  await act(async () => {
    a.replyTo("settings.update", result({}));
    b.replyTo("settings.update", refused);
  });
  await act(async () =>
    a.changed(1, "e", 1, 2, entities(2, "desk", { ...base, defaultPermissionMode: "auto" })),
  );
  expect((await screen.findByRole("alert")).textContent).toBe(
    "harbor did not change: Not allowed here",
  );
  await waitFor(() =>
    expect(screen.getByText("desk: Auto · harbor: Ask for everything")).toBeTruthy(),
  );
  expect([updates(a), updates(b)]).toEqual([[], []]);
  await choose(user, "desk");
  expect(screen.queryByRole("alert")).toBeNull();
});

test("a server that drops before it answers is named", async () => {
  const { user, a, b } = await start();
  await page("sessions", "Sessions");
  await user.click(limit());
  await act(async () => {
    a.replyTo("settings.update", result({}));
    b.replyTo("settings.update", { outcome: "failure", reason: "connection_lost" });
  });
  expect((await screen.findByRole("alert")).textContent).toBe(
    "Could not confirm the change. Check the setting on harbor before trying again.",
  );
});

test("a connection that is off is named once and gets nothing", async () => {
  const { user, a, b } = await start({ off: true });
  await page("sessions", "Sessions");
  expect(screen.getAllByText("harbor is not connected, so it keeps its settings.")).toHaveLength(1);
  await user.click(limit());
  expect([updates(a), updates(b)]).toEqual([[{ continueAfterLimit: true }], []]);
  await user.click(scopes()[0]!);
  expect(await screen.findByRole("option", { name: /^harbor · / })).toBeTruthy();
});

test("a server too old for a setting is left out and named", async () => {
  const { user, a, b } = await start({ harbor: { snoozeUntilLimit: undefined } });
  await page("sessions", "Sessions");
  expect(
    screen.getByText("The server on harbor is too old for this setting, so it is left out."),
  ).toBeTruthy();
  await user.click(screen.getByRole("switch", { name: "Snooze until the limit resets" }));
  expect([updates(a), updates(b)]).toEqual([[{ snoozeUntilLimit: true }], []]);
});

test("one connection has the caption without a choice", async () => {
  const { user, a } = await start({ harbor: null });
  const sessions = await page("sessions", "Sessions");
  expect(sessions.getByText(/^Applies to/).textContent).toBe("Applies to desk.");
  expect(screen.queryByRole("combobox", { name: "Applies to" })).toBeNull();
  await user.click(limit());
  expect(updates(a)).toEqual([{ continueAfterLimit: true }]);
});

test("what belongs to one connection waits for a choice of one", async () => {
  const { user } = await start();
  const worktrees = await page("worktrees", "Worktrees");
  const button = (name: string) => worktrees.getByRole<HTMLButtonElement>("button", { name });
  expect(worktrees.getAllByText(/Choose one connection to change this\./)).toHaveLength(2);
  expect([button("Change…").disabled, button("Clean up worktrees…").disabled]).toEqual([
    true,
    true,
  ]);
  await choose(user, "harbor");
  await waitFor(() => expect(button("Change…").disabled).toBe(false));
  expect(button("Clean up worktrees…").disabled).toBe(false);
});

test("a page of one connection starts at the local one and does not offer all", async () => {
  const { user } = await start();
  await page("mcp", "MCP Servers");
  expect(scopes()[0]!.textContent).toBe("desk");
  await user.click(scopes()[0]!);
  expect((await screen.findAllByRole("option")).map((option) => option.textContent)).toEqual([
    "desk",
    "harbor",
  ]);
});

test("a word list link shows its connection and leaves the choice alone", async () => {
  const { user } = await start();
  act(() => openWordList(forgeId, null, undefined));
  await screen.findByRole("dialog", { name: "Word list" });
  expect(scopes()[0]!.textContent).toBe("harbor");
  await page("sessions", "Sessions");
  expect(scopes()[0]!.textContent).toBe("All connections");
  act(() => openWordList(forgeId, null, undefined));
  await choose(user, "desk");
  expect(scopes()[0]!.textContent).toBe("desk");
});

test("Agents lists each connection, or the chosen one", async () => {
  const { user, a, b } = await start();
  await page("agents", "Agents");
  await act(async () => {
    for (const fake of [a, b])
      while (fake.waiting().includes("agents.list"))
        fake.replyTo("agents.list", result({ agents: [] }));
  });
  expect(await screen.findByRole("region", { name: "desk" })).toBeTruthy();
  expect(await screen.findByRole("region", { name: "harbor" })).toBeTruthy();
  await choose(user, "harbor");
  await waitFor(() => expect(screen.queryByRole("region", { name: "desk" })).toBeNull());
});

test.each([
  ["sessions", "Sessions"],
  ["worktrees", "Worktrees"],
  ["agent-tools", "Agent Tools"],
  ["projects", "Projects"],
  ["connections", "Connections"],
  ["agents", "Agents"],
  ["mcp", "MCP Servers"],
  ["word-list", "Word list"],
] as const)("the %s page has one choice of connection", async (name, title) => {
  await start();
  const dialog = await page(name, title);
  expect(scopes()).toHaveLength(1);
  const section = scopes()[0]!.closest("section");
  expect(section).toBe(
    name === "connections" ? dialog.getByRole("region", { name: "Access" }) : null,
  );
});

test("the dictation page chooses where dictation runs instead of which connection it applies to", async () => {
  await start();
  const dialog = await page("dictation", "Dictation");
  expect(screen.queryAllByRole("combobox", { name: "Applies to" })).toHaveLength(0);
  expect(dialog.getAllByRole("radio").length).toBeGreaterThan(1);
  expect(dialog.getByRole("radiogroup", { name: "Run dictation on" })).toBeTruthy();
});

test("Worktrees names a connection that is off once", async () => {
  await start({ off: true });
  await page("worktrees", "Worktrees");
  expect(screen.getAllByText("harbor is not connected, so it keeps its settings.")).toHaveLength(1);
});

test("Projects lists the chosen connection's projects, and moves to the one that gets a new project", async () => {
  const { user, a, b, source } = await start();
  const project = (fake: Fake, name: string, id = "p1", seq = 2) =>
    act(async () =>
      fake.changed(1, "e", seq - 1, seq, [
        { kind: "project", id, seq, data: { name, path: "/work/" + name } },
      ]),
    );
  await project(a, "reef");
  await project(b, "cove");
  await page("projects", "Projects");
  const listed = () =>
    Array.from(document.querySelectorAll("[data-project-id]"), (row) =>
      row.getAttribute("data-project-id"),
    );
  await waitFor(() => expect(listed()).toEqual([forgeId + "/p1", "local/p1"]));
  await choose(user, "desk");
  await waitFor(() => expect(listed()).toEqual(["local/p1"]));
  act(() => {
    openAddProject("projects", forgeId);
    showAddedProject(forgeId + "/p2", source.forMachine!(forgeId));
  });
  await project(b, "tide", "p2", 3);
  await waitFor(() => expect(listed()).toEqual([forgeId + "/p1", forgeId + "/p2"]));
  expect(scopes()[0]!.textContent).toBe("harbor");
});

test("agents and models that differ are named for each connection, and automatic goes to both", async () => {
  const preset = { agent: "fake", model: null, thinkingLevel: null, fast: false };
  const { user, a, b } = await start({
    desk: { newSessionAgent: preset },
    harbor: { newSessionAgent: null },
  });
  await page("sessions", "Sessions");
  const answer = async (fake: Fake, agents: ReturnType<typeof agent>[]) =>
    act(async () => {
      while (fake.waiting().includes("agents.list"))
        fake.replyTo("agents.list", result({ agents }));
    });
  await answer(a, [agent("fake", "Fake agent")]);
  await answer(b, []);
  expect(await screen.findByText("desk: Fake agent")).toBeTruthy();
  expect(screen.getByText("harbor: Automatic")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Use automatic" }));
  expect([updates(a), updates(b)]).toEqual([
    [{ newSessionAgent: null }],
    [{ newSessionAgent: null }],
  ]);
});
