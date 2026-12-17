import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, test, vi, beforeEach, describe } from "vite-plus/test";
import { createMachinesStore } from "./store";
import { createGitStore } from "../git/store";
import { getOverlays, openPalette, reviewClone, resetOverlays } from "../shell/overlays";
import { toggleBottom } from "../layout/layout";
import { draftFor, getDraft, resetDrafts, setDraft } from "../composer/drafts";
import { noMachine, type ServerState } from "../desktop/server";
import { cleanupTarget } from "../sessions/current";
import { plan, proposal } from "../test/cleanup";
import { allSummary, directorySummary } from "../connection/status";
import { getMemory, remember, resetNewSession } from "../new-session/memory";
import { startNewSession } from "../new-session/start";
import { currentView, getHistory, showView } from "../history/history";
import { ok, failed } from "../sessions/project-actions";
import { missingMachine } from "../sessions/whole-id";
import { renderApp } from "../test/app";
import { pickerName } from "../test/composer-picker";
import { machinesConnected } from "../test/connections";
import { deferred } from "../test/agents";
import {
  anvilId,
  fakeMachines,
  forgeId,
  localSummary,
  sshState,
  sshSummary,
} from "../test/machines";
import {
  agent,
  archivedEntity,
  connectedState,
  fakeServer,
  machine,
  result,
  sessionEntity,
  machine as machineEntity,
} from "../test/server";
import { chooseSpeechMachine } from "../dictation/place";
import { createWorkspace } from "./workspace";
import { type Entity } from "@whaleshark/protocol";
import { type Desktop } from "../desktop/desktop";
import { getCommitDraft, resetCommitDrafts, setCommitDraft } from "../git/drafts";
import { createServerSource } from "../sessions/server-source";
import { type MachineSummary } from "./interface";

const row = (key: string) =>
  document.querySelector<HTMLButtonElement>('button[data-row-id="' + key + '"]');
const button = (name: string) => screen.getByRole("button", { name });
const build = "000000000001";
const view = () => currentView(getHistory());
async function chooseMachine(user: ReturnType<typeof renderApp>["user"], name: RegExp) {
  await user.click(screen.getByRole("combobox", { name: "Connection" }));
  await user.click(await screen.findByRole("option", { name }));
}

const notice = () => screen.queryByRole("group", { name: "Sessions shown" });

async function search(user: ReturnType<typeof renderApp>["user"], query: string) {
  await user.keyboard("{Control>}k{/Control}");
  const palette = within(await screen.findByRole("dialog", { name: "Command palette" }));
  await waitFor(() => expect(document.activeElement).toBe(palette.getByRole("combobox")));
  await user.paste(query);
  return palette
    .queryAllByRole("option", { name: /^Show sessions from/ })
    .map((option) => option.textContent);
}

test("the palette limits the sidebar to one connection without leaving a conversation or moving its recording, and the sidebar ends it", async () => {
  chooseSpeechMachine(build);
  const workspace = createWorkspace({});
  const { user } = renderApp({ workspace });
  await machinesConnected(workspace.source, 2);
  expect(button("Connections: Sample data")).toBeTruthy();
  expect(document.body.textContent).not.toContain("This computer");
  const state = workspace.source.getState()!;
  expect(state.machines.map((m) => m.name)).toEqual(["workstation", "build-linux", "vps-eu"]);
  expect(state.projects.filter((p) => p.name === "whaleshark").length).toBeGreaterThan(1);
  const stale = row("000000000002/s03")!;
  expect(stale.textContent).toContain("On vps-eu, reconnecting (last known state)");
  expect(stale.className).toContain("text-muted");
  const id = build + "/s05";
  const entry = row(id)!;
  expect(entry.getAttribute("aria-label")).not.toContain("build-linux");
  expect(document.getElementById(entry.getAttribute("aria-describedby")!)?.textContent).toContain(
    "On build-linux, connected",
  );
  const remote = workspace.tools.get(build)!.dictation;
  const begin = vi.spyOn(remote, "begin"),
    cancel = vi.spyOn(remote, "cancel");
  const here = vi.spyOn(workspace.tools.get("local")!.dictation, "begin");
  await user.click(entry);
  expect(view()).toEqual({ kind: "session", id });
  await user.click(button("Dictate"));
  await waitFor(() => expect(begin).toHaveBeenCalledTimes(1));
  expect(here).not.toHaveBeenCalled();
  const history = getHistory();
  expect(notice()).toBeNull();
  expect(await search(user, "show sessions from")).toEqual([
    "Show sessions from workstation",
    "Show sessions from build-linux",
    "Show sessions from vps-eu",
  ]);
  await user.click(screen.getByRole("option", { name: "Show sessions from workstation" }));
  await waitFor(() => expect(notice()?.textContent).toContain("Only workstation"));
  expect(row(id)).toBeNull();
  expect(row("000000000002/s03")).toBeTruthy();
  expect(row(build + "/s02")).toBeTruthy();
  expect(getHistory()).toBe(history);
  expect(cancel).not.toHaveBeenCalled();
  expect(button("Dictate").getAttribute("aria-pressed")).toBe("true");
  await user.click(button("Dictate"));
  expect(await search(user, "show sessions from")).toEqual([
    "Show sessions from all connections",
    "Show sessions from build-linux",
    "Show sessions from vps-eu",
  ]);
  await user.keyboard("{Escape}");
  await user.click(button("Settings"));
  await user.click(button("Projects"));
  const projects = [...document.querySelectorAll<HTMLElement>("[data-project-id]")];
  expect(projects.length).toBeGreaterThan(0);
  expect(new Set(projects.map((p) => p.dataset.projectId!.split("/")[0])).size).toBe(3);
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Connections" }));
  const connections = within(await screen.findByRole("dialog", { name: "Connections" }));
  expect(connections.queryByText("Local")).toBeNull();
  await user.keyboard("{Escape}");
  await user.click(button("Show sessions from all connections"));
  await waitFor(() => expect(notice()).toBeNull());
  expect(row(id)).toBeTruthy();
  expect(view()).toEqual({ kind: "session", id });
  expect(document.activeElement).toBe(button("Search"));
});

test("without several connections there is nothing to choose", async () => {
  const { user } = renderApp();
  expect(await search(user, "show sessions from")).toEqual([]);
  expect(notice()).toBeNull();
});

const raw = "s/1",
  key = forgeId + "/" + raw;
async function desktopApp() {
  const local = localSummary();
  const remote = sshSummary(forgeId, "Forge", connectedState(1, "1", [], forgeId));
  const machines = fakeMachines([local, remote]);
  const a = fakeServer(local.state),
    b = fakeServer(remote.state);
  machines.part.server = (id) => (id === "local" ? a.server : b.server);
  const pages = {
    open: vi.fn(),
    close: vi.fn(),
    place: vi.fn(),
    focus: vi.fn(),
    shortcuts: vi.fn(),
    onChange: () => () => {},
  };
  const desktop = { server: a.server, machines: machines.part, pages };
  const workspace = createWorkspace(desktop);
  const { user } = renderApp({ desktop, workspace });
  await waitFor(() => expect(b.waiting()).toContain("directory.subscribe"));
  await act(async () => {
    for (const fake of [b, a]) {
      fake.replyTo("agents.list", result({ agents: [agent("fake", "Fake")] }));
      fake.subscribed(1, {
        epoch: "e",
        seq: 1,
        reset: true,
        entities: [
          machine("server", 1),
          { kind: "project", id: "p1", seq: 1, data: { name: "Same", path: "/same" } },
          sessionEntity(raw, 1),
        ],
      });
    }
  });
  await machinesConnected(workspace.source, 2);
  return { workspace, user, a, b, local, remote, machines, pages };
}

test("a link loss keeps a read-only conversation that Enter leaves alone, and retirement prunes its history and draft", async () => {
  const { user, b, local, remote, machines, workspace } = await desktopApp();
  await user.click(row(key)!);
  expect(view()).toEqual({ kind: "session", id: key });
  const send = vi.spyOn(workspace.source.forMachine!(forgeId), "send");
  act(() => draftFor(key, forgeId).update({ text: "   remote draft   " }));
  const lost = sshState(forgeId, { state: "unavailable", connectedBefore: true, message: "lost" });
  act(() => {
    b.setState(lost);
    machines.set([local, { ...remote, state: lost }]);
  });
  await screen.findByText("Forge is not connected");
  await waitFor(() => expect(row(key)?.textContent).toContain("reconnecting (last known state)"));
  expect(screen.getByPlaceholderText("Send a message").hasAttribute("readonly")).toBe(true);
  fireEvent.keyDown(screen.getByPlaceholderText("Send a message"), { key: "Enter" });
  expect(send).not.toHaveBeenCalled();
  expect(draftFor(key, forgeId).read().text).toBe("   remote draft   ");
  expect(view()).toEqual({ kind: "session", id: key });
  act(() => machines.set([local, { ...remote, name: "Renamed", state: lost }]));
  expect(row(key)?.textContent).toContain("On Renamed");
  act(() => machines.set([local]));
  expect(screen.getByRole("alert").textContent).toContain("Renamed was disconnected");
  expect(row(key)).toBeNull();
  expect(row("local/" + raw)).toBeTruthy();
  expect(getHistory().views).not.toContainEqual({ kind: "session", id: key });
  expect(draftFor(key, forgeId).read().text).toBe("");
});

test("Git, pull requests, Files, folders, uploads, fresh agents and setup use the owner's part", async () => {
  const { workspace, a, b } = await desktopApp();
  const { git, files } = workspace.tools.get(forgeId)!;
  const source = workspace.source.forMachine!(forgeId);
  const before = a.requests.length;
  expect(await files.list("local/" + raw)).toEqual(failed(missingMachine));
  expect(await git.status("local/" + raw)).toEqual(failed(missingMachine));
  void git.status(key);
  void git.baseFiles(key);
  void git.account();
  void git.getPullRequest(key);
  void files.list(key);
  void files.read(key, "path", 0);
  void files.search(key, "text", { regex: false, caseSensitive: false });
  const folder = source.listFolder({ hidden: false });
  void source.listAgents();
  void source.listAgents(true);
  void source.setupInput({ run: "same", text: "answer" });
  void source.setupStop({ run: "same" });
  const bytes = new Uint8Array([1]);
  const signal = new AbortController().signal;
  b.upload.mockResolvedValueOnce({ outcome: "failure", reason: "timeout" });
  await source.upload("test", bytes, signal);
  expect(b.upload).toHaveBeenCalledWith({ name: "test", size: 1 }, bytes, signal);
  expect(a.upload).not.toHaveBeenCalled();
  expect(a.requests).toHaveLength(before);
  for (const method of [
    "files.list",
    "files.read",
    "files.search",
    "git.status",
    "git.baseFiles",
  ]) {
    expect(b.requests.find((r) => r.method === method)?.params).toMatchObject({
      target: { session: raw },
    });
  }
  expect(b.requests.find((r) => r.method === "pullRequests.get")?.params).toEqual({ session: raw });
  expect(b.waiting()).toEqual(
    expect.arrayContaining([
      "forge.account",
      "folders.list",
      "agents.setupInput",
      "agents.setupStop",
    ]),
  );
  expect(b.waiting().filter((method) => method === "agents.list")).toHaveLength(2);
  b.replyTo(
    "folders.list",
    result({
      path: "/folder",
      parent: "/",
      home: "/folder",
      project: "p1",
      truncated: false,
      entries: [{ name: "child", git: false, link: false, readable: true, project: "p/2" }],
    }),
  );
  expect(await folder).toMatchObject({
    value: { project: forgeId + "/p1", entries: [{ project: forgeId + "/p/2" }] },
  });
  source.retryConnection();
  expect(b.retry).toHaveBeenCalledTimes(1);
  expect(a.retry).not.toHaveBeenCalled();
});

test("returning to Forge ignores the earlier agent listing's late reply on the same connection", async () => {
  const { b, user } = await desktopApp();
  await chooseMachine(user, /^Forge/);
  expect(b.waiting()).toContain("agents.list");
  await chooseMachine(user, /^This computer/);
  await chooseMachine(user, /^Forge/);
  await act(async () =>
    b.replyTo("agents.list", result({ agents: [agent("old", "Abandoned agent")] })),
  );
  expect(screen.queryByText(/Abandoned/)).toBeNull();
  expect(pickerName()).toContain("Loading agents");
  await act(async () =>
    b.replyTo("agents.list", result({ agents: [agent("new", "Current agent")] })),
  );
  expect(pickerName()).toContain("Current agent");
});

test("changing target abandons the start and upload but changing the filter preserves both", async () => {
  const { workspace, user, machines, local, remote, a, b } = await desktopApp();
  const field = () =>
    screen.getByPlaceholderText("Describe a task or ask a question") as HTMLTextAreaElement;
  const here = workspace.source.forMachine!("local");
  const controller = new AbortController();
  fireEvent.change(field(), { target: { value: "local text" } });
  act(() =>
    draftFor("", "local").update({
      chips: [{ state: "uploading", file: { name: "test", size: 1, kind: "file" }, controller }],
    }),
  );
  const response = deferred<{ outcome: "started"; session: string }>();
  vi.spyOn(here, "startSession").mockReturnValue(response.promise);
  let started: ReturnType<typeof startNewSession>;
  act(() => {
    started = startNewSession(here, {
      project: "local/p1",
      agent: "fake",
      text: "local text",
      mode: null,
      model: null,
      thinkingLevel: null,
    });
  });
  expect(getMemory().starting).toBe(true);
  act(() => machines.set([local, { ...remote, selection: 1 }]));
  expect(getMemory().starting).toBe(true);
  expect(field().value).toBe("local text");
  expect(controller.signal.aborted).toBe(false);
  await chooseMachine(user, /^Forge/);
  expect(getMemory().starting).toBe(false);
  expect(field().value).toBe("");
  expect(draftFor("", forgeId).read().chips).toEqual([]);
  fireEvent.change(field(), { target: { value: "other text" } });
  await act(async () => {
    response.resolve({ outcome: "started", session: "local/" + raw });
    await started;
  });
  expect(view().kind).toBe("new");
  expect(field().value).toBe("other text");
  act(() => machines.set([local, remote]));
  expect(field().value).toBe("other text");
  await chooseMachine(user, /^This computer/);
  expect(field().value).toBe("local text");
  expect(controller.signal.aborted).toBe(true);
  expect(draftFor("", "local").read().chips[0]?.state).toBe("failed");
  expect([...a.waiting(), ...b.waiting()]).not.toContain("sessions.send");
});

test("the All connections dot follows the worst active state, including a directory that has not caught up", () => {
  const statuses = [
    ["needs-person", "Needs you"],
    ["incompatible", "Server incompatible"],
    ["unavailable", "Cannot reach the server"],
    ["not-installed", "Server needs an update"],
    ["not-running", "Server not running"],
    ["connecting", "Connecting"],
    ["connected", "Connected"],
  ] as const;
  const summaries = statuses.map(([state]) => ({
    ...localSummary(),
    archivedCount: null,
    settings: null,
    connection: {
      source: "server" as const,
      machine: null,
      live: true,
      tooOld: false,
      state: sshState("local", { state, reason: "old" }),
    },
  }));
  const live = summaries.at(-1)!;
  const syncing = { ...live, connection: { ...live.connection, live: false } };
  const old = { ...syncing, connection: { ...syncing.connection, tooOld: true } };
  expect(allSummary([live, syncing]).text).toBe("Syncing");
  expect(allSummary([syncing, old]).text).toBe("Server needs an update");
  for (const [index, [, text]] of statuses.entries()) {
    expect(allSummary(summaries.slice(index).reverse()).text).toBe(text);
    expect(allSummary(summaries.slice(index)).text).toBe(text);
  }
  expect(allSummary([syncing, summaries[4]!]).text).toBe("Server not running");
  expect(allSummary([old, summaries[2]!]).text).toBe("Cannot reach the server");
  expect(allSummary([summaries[4]!, old]).text).toBe("Server needs an update");
  const off = { ...summaries[0]!, active: false };
  expect(directorySummary(off).text).toBe("Not connected");
  expect(allSummary([off, live]).text).toBe("Connected");
});

test("All on a client without a local server shows the remote directory but never guesses a start target", async () => {
  const forge = sshSummary(forgeId, "Forge", connectedState(1, "1", [], forgeId));
  const machines = fakeMachines([forge]);
  const fake = fakeServer(forge.state);
  const server = vi.fn(() => fake.server);
  machines.part.server = server;
  const desktop = {
    localServer: false,
    server: fakeServer(noMachine).server,
    machines: machines.part,
  };
  const workspace = createWorkspace(desktop);
  const { user } = renderApp({ desktop, workspace });
  await waitFor(() => expect(fake.waiting()).toContain("directory.subscribe"));
  await act(async () => {
    fake.subscribed(1, {
      epoch: "e",
      seq: 1,
      reset: true,
      entities: [machine("server", 1), sessionEntity(raw, 1)],
    });
  });
  await machinesConnected(workspace.source, 1);
  expect(screen.getByText("Choose a connection to start a session.")).toBeTruthy();
  expect(workspace.source.getConnection()).toMatchObject({ state: noMachine });
  expect(server).toHaveBeenCalledExactlyOnceWith(forgeId);
  expect(document.body.textContent).not.toContain("This computer");
  await user.click(row(key)!);
  expect(view()).toEqual({ kind: "session", id: key });
  expect(fake.waiting()).toContain("timeline.subscribe");
  expect(fake.waiting()).not.toContain("sessions.start");
});

test("removing the chosen machine on a client without This computer requires another choice", async () => {
  const remote = sshSummary(forgeId, "Forge", connectedState(1, "1", [], forgeId));
  const other = sshSummary(anvilId, "Anvil", undefined, { active: false });
  const machines = fakeMachines([remote, other]);
  const forge = fakeServer(remote.state);
  const away = fakeServer(other.state);
  machines.part.server = (id) => (id === forgeId ? forge.server : away.server);
  const desktop = {
    localServer: false,
    server: fakeServer(noMachine).server,
    machines: machines.part,
  };
  const workspace = createWorkspace(desktop);
  const { user } = renderApp({ desktop, workspace });
  await waitFor(() => expect(forge.waiting()).toContain("directory.subscribe"));
  await act(async () => forge.subscribed(1, { epoch: "e", seq: 1, reset: true, entities: [] }));
  await machinesConnected(workspace.source, 1);
  await chooseMachine(user, /^Forge/);
  const picker = () => screen.getByRole("combobox", { name: "Connection" });
  fireEvent.click(within(screen.getByRole("main")).getByRole("button", { name: "Add project" }));
  expect(picker().textContent).toContain("Forge");
  fireEvent.change(screen.getByLabelText("Folder"), { target: { value: "/old" } });
  act(() => machines.set([other]));
  expect(picker().textContent).toBe("Choose a connection");
  expect(screen.getByLabelText<HTMLInputElement>("Folder").value).toBe("");
  expect((button("Home") as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(button("Cancel"));
  expect(picker().textContent).toBe("Choose a connection");
  expect(screen.getByText("Choose a connection to start a session.")).toBeTruthy();
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" }).readOnly).toBe(true);
  fireEvent.change(screen.getByRole("textbox", { name: "Message" }), { target: { value: "Go" } });
  expect((button("Send") as HTMLButtonElement).disabled).toBe(true);
  await user.click(picker());
  const anvil = () => screen.getByRole("option", { name: "Anvil" });
  expect((await screen.findByRole("option", { name: "Anvil" })).getAttribute("aria-disabled")).toBe(
    "true",
  );
  const back = connectedState(2, "2", [], anvilId);
  act(() => {
    away.setState(back);
    machines.set([sshSummary(anvilId, "Anvil", back)]);
  });
  await waitFor(() => expect(away.waiting()).toContain("directory.subscribe"));
  await act(async () => away.subscribed(2, { epoch: "a", seq: 1, reset: true, entities: [] }));
  await machinesConnected(workspace.source, 1);
  expect(picker().textContent).toBe("Choose a connection");
  await waitFor(() => expect(anvil().getAttribute("aria-disabled")).toBeNull());
  await user.click(anvil());
  expect(picker().textContent).toContain("Anvil");
  expect(machines.mocks.connect).not.toHaveBeenCalled();
});

test("cleanup follows one explicit machine, qualifying reports and rejecting mixed selections", async () => {
  const { workspace, machines, a, b, local, remote } = await desktopApp();
  expect(cleanupTarget()?.source).toBe(workspace.source.forMachine!("local"));
  act(() => machines.set([local, { ...remote, selection: 1 }]));
  const target = cleanupTarget()!.source;
  expect(target).toBe(workspace.source.forMachine!(forgeId));
  const report = target.cleanupPlan();
  b.replyTo(
    "worktrees.cleanupPlan",
    result({
      ...plan,
      proposed: [proposal(raw)],
      skipped: [{ session: "other", branch: "other", reason: "recent", message: "Recent" }],
    }),
  );
  await waitFor(() => expect(b.waiting()).toContain("sessions.get"));
  b.replyTo(
    "sessions.get",
    result({ epoch: "e", sessions: [sessionEntity("other", 1)], missing: [] }),
  );
  const reply = await report;
  expect(reply).toMatchObject({
    value: { proposed: [{ session: key }], skipped: [{ session: forgeId + "/other" }] },
  });
  expect(reply.ok && reply.value.names?.get(forgeId + "/other")?.project).toBe(forgeId + "/p1");
  const selection = { plan: plan.plan, remove: [key], deleteBranches: [key] };
  for (const field of ["remove", "deleteBranches"]) {
    expect(await target.cleanUp({ ...selection, [field]: ["local/" + raw] })).toEqual(
      failed(missingMachine),
    );
  }
  expect(b.waiting()).not.toContain("worktrees.cleanUp");
  act(() => machines.set([local, remote]));
  const resultOfCleanup = target.cleanUp(selection);
  expect(b.requests.find((r) => r.method === "worktrees.cleanUp")?.params).toEqual({
    plan: plan.plan,
    remove: [raw],
    deleteBranches: [raw],
  });
  b.replyTo("worktrees.cleanUp", result({ results: [{ session: raw, outcome: "changed" }] }));
  expect(await resultOfCleanup).toEqual(ok({ results: [{ session: key, outcome: "changed" }] }));
  expect(a.waiting()).not.toContain("worktrees.cleanUp");
});

test("a clone retry stays on its machine through filter changes and clears on replacement", async () => {
  const { workspace, machines, local, remote } = await desktopApp();
  const retry = { url: "https://example.test/repo.git", parent: "/work", name: "repo" };
  act(() => reviewClone(retry, workspace.source.forMachine!("local")));
  await screen.findByDisplayValue(retry.url);
  act(() => machines.set([local, { ...remote, selection: 1 }]));
  expect(screen.getByDisplayValue(retry.url)).toBeTruthy();
  expect(screen.getByRole("combobox", { name: "Connection" }).textContent).toContain(
    "This computer",
  );
  act(() => machines.set([{ ...local, route: 2 }, remote]));
  expect(screen.queryByDisplayValue(retry.url)).toBeNull();
  expect(screen.getByLabelText<HTMLInputElement>("Repository URL").value).toBe("");
  expect(getOverlays().cloneReview).toBeUndefined();
});

test("opening another waiting session marks it read on its own machine", async () => {
  const { user, a, b } = await desktopApp();
  act(() => {
    for (const fake of [a, b])
      fake.changed(1, "e", 1, 2, [
        sessionEntity(raw, 2, {
          state: "needs-you",
          unread: fake === b,
          request: { id: "r", kind: "approval", at: 1, seq: 1 },
        }),
      ]);
  });
  await waitFor(() => expect(row(key)?.textContent).toContain("Needs you"));
  await user.click(row("local/" + raw)!);
  await user.click(await screen.findByRole("button", { name: "1 other session waiting" }));
  expect(view()).toEqual({ kind: "session", id: key });
  expect(b.requests).toContainEqual(
    expect.objectContaining({ method: "sessions.markRead", params: { session: raw } }),
  );
  expect(a.waiting()).not.toContain("sessions.markRead");
});

const lost = () =>
  sshState(forgeId, { state: "unavailable", connectedBefore: true, message: "lost" });
function reconnect(b: ReturnType<typeof fakeServer>) {
  b.setState(connectedState(2, "1", [], forgeId));
  b.replyTo("agents.list", result({ agents: [agent("fake", "Fake")] }, 2));
}
function caughtUp(b: ReturnType<typeof fakeServer>) {
  b.subscribed(2, { epoch: "e", seq: 1, reset: false, entities: [] });
}

test("an unchanged palette query searches a machine once its directory catches up", async () => {
  const { a, b, workspace } = await desktopApp();
  act(() => b.setState(lost()));
  await waitFor(() => expect(workspace.source.getState()?.archived.incomplete).toEqual(["Forge"]));
  act(() => openPalette());
  fireEvent.change(await screen.findByRole("combobox"), { target: { value: "needle" } });
  await screen.findByText(/Incomplete on Forge/);
  await waitFor(() => expect(a.waiting()).toContain("sessions.archived"));
  await act(async () =>
    a.replyTo("sessions.archived", result({ epoch: "e", sessions: [], next: null })),
  );
  act(() => reconnect(b));
  expect(b.waiting()).not.toContain("sessions.archived");
  await act(async () => caughtUp(b));
  await waitFor(() => expect(a.waiting()).toContain("sessions.archived"));
  await act(async () =>
    a.replyTo("sessions.archived", result({ epoch: "e", sessions: [], next: null })),
  );
  await waitFor(() =>
    expect(b.requests.find((r) => r.method === "sessions.archived")?.params).toEqual({
      query: "needle",
    }),
  );
});

test("attached Git refreshes once the reconnected directory is live", async () => {
  const { workspace, b } = await desktopApp();
  const store = createGitStore(workspace.tools.get(forgeId)!.git, key);
  const detach = store.attach();
  try {
    const reply = async (connection: number) =>
      act(async () =>
        b.replyTo("git.status", result({ folder: "/work", repository: null }, connection)),
      );
    await reply(1);
    expect(store.getSnapshot().status.kind).toBe("shown");
    act(() => b.setState(lost()));
    await act(async () => reconnect(b));
    expect(b.waiting()).not.toContain("git.status");
    await act(async () => caughtUp(b));
    await waitFor(() => expect(b.waiting()).toContain("git.status"));
    await reply(2);
    expect(store.getSnapshot().status.kind).toBe("shown");
  } finally {
    detach();
    store.dispose();
  }
});

test("the page provider and the terminal pane use the raw session suffix on its machine", async () => {
  const { user, b, a, pages } = await desktopApp();
  await user.click(row(key)!);
  act(() => toggleBottom());
  await waitFor(() =>
    expect(b.requests.find((r) => r.method === "terminals.list")?.params).toEqual({
      target: { session: raw },
      watch: true,
    }),
  );
  expect(a.waiting()).not.toContain("terminals.list");
  await act(async () =>
    b.replyTo(
      "timeline.fetch",
      result({
        items: [
          {
            kind: "page",
            id: "item",
            page: "page",
            title: "Chart",
            seq: 1,
            rev: 1,
            time: 1,
            size: 6,
            removed: false,
          },
        ],
        older: false,
      }),
    ),
  );
  await user.click(await screen.findByRole("button", { name: "Open page Chart" }));
  expect(pages.open).toHaveBeenCalledWith(
    expect.objectContaining({ machine: forgeId, session: raw, page: "page" }),
  );
});

test("a late initial machine list cannot replace a newer route or restore its drafts", async () => {
  const local = localSummary(),
    remote = sshSummary(forgeId, "Forge");
  const machines = fakeMachines([local, remote]);
  const initial = deferred<(typeof local)[]>();
  machines.part.list = () => initial.promise;
  const store = createMachinesStore(machines.part);
  const stop = store.start();
  try {
    machines.set([local, remote]);
    const controller = new AbortController();
    draftFor(key, forgeId).update({
      text: "old",
      chips: [{ state: "uploading", controller, file: { name: "test", kind: "file", size: 1 } }],
    });
    draftFor("local/" + raw, "local").update({ text: "keep" });
    const next = [local, { ...remote, route: 3 }];
    machines.set(next);
    initial.resolve([local, remote]);
    await initial.promise;
    expect(store.get().machines).toEqual(next);
    expect(controller.signal.aborted).toBe(true);
    expect(draftFor(key, forgeId).read().text).toBe("");
    expect(draftFor("local/" + raw, "local").read().text).toBe("keep");
  } finally {
    stop();
  }
});

test("a filtered-out conversation looks up and opens its own archived launcher with hidden characters revealed", async () => {
  const { a, b, user, local, remote, machines } = await desktopApp();
  const launcher = "origin/" + "🐋".repeat(193);
  act(() => {
    a.changed(1, "e", 1, 2, [sessionEntity(launcher, 2, { title: "Local copy" })]);
    b.changed(1, "e", 1, 2, [
      { kind: "project", id: "other", seq: 2, data: { name: "Build\u202e", path: "/other" } },
      sessionEntity(raw, 2, { startedBy: launcher }),
    ]);
  });
  const description = () =>
    document.getElementById(row(key)!.getAttribute("aria-describedby")!)!.textContent;
  await waitFor(() => expect(description()).toContain("Started by another session"));
  expect(description()).toContain("On Forge, connected");
  await user.click(row(key)!);
  act(() => machines.set([{ ...local, selection: 1 }, remote]));
  expect(row(key)).toBeNull();
  expect(b.requests.filter((r) => r.method === "sessions.get").map((r) => r.params)).toEqual([
    { sessions: [launcher] },
  ]);
  expect(a.waiting()).not.toContain("sessions.get");
  await act(async () =>
    b.replyTo(
      "sessions.get",
      result({
        epoch: "e",
        missing: [],
        sessions: [
          archivedEntity(launcher, 2, 1, { project: "other", title: "Plan\u200b", unread: true }),
        ],
      }),
    ),
  );
  const link = await screen.findByRole("button", {
    name: "Open session Plan[U+200B] (Build[U+202E])",
  });
  expect(b.waiting()).not.toContain("sessions.markRead");
  await user.click(link);
  expect(view()).toEqual({ kind: "session", id: forgeId + "/" + launcher });
  expect(b.requests.find((r) => r.method === "sessions.markRead")?.params).toEqual({
    session: launcher,
  });
  expect(a.waiting()).not.toContain("sessions.markRead");
});

test("a remote row previews and moves only its own checkout while the filter and open session differ", async () => {
  const { a, b, local, remote, machines, user } = await desktopApp();
  const name = "🐋".repeat(63) + "\u202e";
  const path = "/" + "🐋".repeat(4094) + "\t";
  act(() => {
    machines.set([local, { ...remote, name }]);
    b.changed(1, "e", 1, 2, [
      sessionEntity(raw, 2, { title: "x".repeat(199) + "\u202eoverflow" }),
      { kind: "project", id: "p1", seq: 2, data: { name: "Same", path } },
    ]);
  });
  await user.click(row("local/" + raw)!);
  await waitFor(() => expect(row(key)?.textContent).toContain("xxx"));
  fireEvent.contextMenu(row(key)!);
  await user.click(await screen.findByRole("menuitem", { name: "Move to worktree…" }));
  const dialog = screen.getByRole("dialog", { name: "Move to worktree" });
  expect(dialog.textContent).toContain("x".repeat(199) + "\u202e…");
  expect(dialog.textContent).toContain(name);
  expect(dialog.textContent).toContain(path.slice(0, -1) + "\\t");
  expect(dialog.querySelectorAll('[data-hidden-character="U+202E"]')).toHaveLength(2);
  expect(b.requests.find((r) => r.method === "git.status")?.params).toEqual({
    target: { session: raw },
  });
  await act(async () =>
    b.replyTo("git.status", { outcome: "error", code: "git_busy", message: "Busy" }),
  );
  await user.click(button("Move"));
  expect(b.requests.find((r) => r.method === "sessions.moveToWorktree")).toMatchObject({
    params: { session: raw },
    options: { timeoutMs: 600000 },
  });
  act(() =>
    machines.set([
      { ...local, selection: 1 },
      { ...remote, name },
    ]),
  );
  await act(async () =>
    b.replyTo("sessions.moveToWorktree", {
      outcome: "error",
      code: "session_busy",
      message: "Another project is using this checkout.",
    }),
  );
  expect(dialog.textContent).toContain("Another project is using this checkout.");
  expect(a.waiting()).not.toContain("sessions.moveToWorktree");
  act(() => machines.set([local]));
  expect(button("Move").hasAttribute("disabled")).toBe(true);
  await user.click(button("Cancel"));
  expect(view()).toEqual({ kind: "session", id: "local/" + raw });
});

test("the composer lists local and uninstalled machines even before session data is available", async () => {
  const local = localSummary();
  const remote = sshSummary(
    forgeId,
    "harbor",
    sshState(forgeId, { state: "not-installed", reason: "missing" }),
  );
  const machines = fakeMachines([local, remote]);
  const desktop = { server: machines.part.server("local"), machines: machines.part };
  const workspace = createWorkspace(desktop);
  const { user } = renderApp({ desktop, workspace });
  await waitFor(() => expect(workspace.source.getState()?.machines).toHaveLength(2));
  const sidebar = within(screen.getByRole("complementary", { name: "Sidebar" }));
  expect(sidebar.getByRole("button", { name: "Connections: Connected" })).toBeTruthy();
  expect(sidebar.queryByText(/not installed|No sessions yet/i)).toBeNull();
  const here = workspace.source.forMachine!("local");
  const state = vi.spyOn(here, "getState").mockReturnValue(undefined);
  await user.click(screen.getByRole("combobox", { name: "Connection" }));
  expect(await screen.findByRole("option", { name: "This computer" })).toBeTruthy();
  const target = await screen.findByRole("option", { name: "harbor" });
  expect(target.getAttribute("aria-disabled")).toBe("true");
  state.mockRestore();
  await user.click(target);
  expect(screen.getByRole("combobox", { name: "Connection" }).textContent).toBe("This computer");
});

describe("leaving a machine", () => {
  const flush = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));

  const project = { kind: "project", id: "p1", seq: 2, data: { name: "One", path: "/code/one" } };
  const sessionOf = (id: string): Entity =>
    ({
      kind: "session",
      id,
      seq: 3,
      data: {
        project: "p1",
        agent: "fake",
        title: `Title of ${id}`,
        state: "idle",
        created: 1,
        lastActivity: 1,
      },
    }) as Entity;

  const hostKeyChanged = sshState(forgeId, {
    state: "needs-person",
    reason: "host-key-changed",
    message: "REMOTE HOST IDENTIFICATION HAS CHANGED",
  });

  beforeEach(() => {
    resetOverlays();
    resetDrafts();
    resetCommitDrafts();
    resetNewSession();
  });

  async function renderDesktop(
    options: {
      list?: MachineSummary[];
      sessions?: string[];
      state?: ServerState;
    } = {},
  ) {
    const { sessions = [], state = connectedState(1) } = options;
    const list = options.list ?? [
      localSummary(),
      sshSummary(forgeId, "Forge", hostKeyChanged),
      sshSummary(anvilId, "Anvil", undefined, { active: false }),
    ];
    const fake = fakeServer(state);
    const machines = fakeMachines(list);
    const source = createServerSource(fake.server);
    const desktop: Desktop = { server: fake.server, machines: machines.part };
    const rendered = renderApp({ source, desktop });
    await flush();
    if (state.state === "connected") {
      await act(async () => {
        fake.subscribed(state.connection, {
          epoch: "e1",
          seq: 5,
          reset: true,
          entities: [machineEntity("this", 1), project, ...sessions.map(sessionOf)] as Entity[],
        });
      });
      await flush();
    }
    return { ...rendered, fake, machines, source };
  }

  const rows = () =>
    [...document.querySelectorAll("[data-row-id]")].map((row) => row.getAttribute("data-row-id"));

  type Harness = Awaited<ReturnType<typeof renderDesktop>>;

  async function leaveAndReturn(
    { fake, machines }: Harness,
    back: { connection: number; sessions: string[]; meanwhile?: () => void },
  ) {
    act(() => fake.setState(hostKeyChanged));
    act(() => machines.set([localSummary(), sshSummary(forgeId, "Forge", hostKeyChanged)]));
    act(() => fake.setState(connectedState(back.connection)));
    if (back.meanwhile) act(back.meanwhile);
    await act(async () => {
      fake.subscribed(back.connection, {
        epoch: "e2",
        seq: 1,
        reset: true,
        entities: [machineEntity("this", 1), project, ...back.sessions.map(sessionOf)] as Entity[],
      });
    });
    await flush();
  }

  describe("the source moving to another machine", () => {
    test("starts over on the machine's state, closes the open conversation, and opens it again only once when the machine is chosen again", async () => {
      const { fake, machines, source } = await renderDesktop({ sessions: ["s1", "s2"] });
      expect(rows()).toEqual(["s1", "s2"]);
      act(() => showView({ kind: "session", id: "s2" }));
      expect(currentView(getHistory())).toEqual({ kind: "session", id: "s2" });
      act(() => fake.setState(hostKeyChanged));
      expect(rows()).toEqual([]);
      expect(source.getState()).toBeUndefined();
      expect(screen.getByRole("button", { name: /^Connections: Host key changed$/ })).toBeTruthy();
      expect(currentView(getHistory())).toEqual({ kind: "new" });

      act(() => machines.set([localSummary(), sshSummary(forgeId, "Forge", hostKeyChanged)]));
      act(() => fake.setState(connectedState(2)));
      expect(currentView(getHistory())).toEqual({ kind: "new" });
      await act(async () => {
        fake.subscribed(2, {
          epoch: "e2",
          seq: 1,
          reset: true,
          entities: [
            machineEntity("this", 1),
            project,
            sessionOf("s1"),
            sessionOf("s2"),
          ] as Entity[],
        });
      });
      await flush();
      expect(currentView(getHistory())).toEqual({ kind: "session", id: "s2" });
      act(() => showView({ kind: "new" }));
      act(() => fake.setState(connectedState(3)));
      await act(async () => {
        fake.subscribed(3, { epoch: "e2", seq: 2, reset: false, entities: [] });
      });
      await flush();
      expect(currentView(getHistory())).toEqual({ kind: "new" });
    });

    test("opens the conversation again when the app itself goes back to the machine", async () => {
      const { fake } = await renderDesktop({ sessions: ["s1", "s2"] });
      act(() => showView({ kind: "session", id: "s2" }));
      act(() => fake.setState(hostKeyChanged));
      expect(currentView(getHistory())).toEqual({ kind: "new" });
      act(() => fake.setState(connectedState(2)));
      await act(async () => {
        fake.subscribed(2, {
          epoch: "e2",
          seq: 1,
          reset: true,
          entities: [machineEntity("this", 1), project, sessionOf("s2")] as Entity[],
        });
      });
      await flush();
      expect(currentView(getHistory())).toEqual({ kind: "session", id: "s2" });
    });

    test("keeps what was typed in a machine's sessions, until that machine has the session no more", async () => {
      const harness = await renderDesktop({ sessions: ["s1", "s2"] });
      setDraft("s1", "half a message");
      setCommitDraft("s1", "half a commit");
      setDraft("s2", "another");
      setCommitDraft("s2", "another commit");
      const { fake } = harness;
      const forgeConnected = sshState(forgeId, {
        state: "connected",
        connection: 2,
        server: { name: "whaleshark-server", version: "0.0.0" },
        protocol: 1,
        features: [],
      });
      act(() => fake.setState(forgeConnected));
      await act(async () => {
        fake.subscribed(2, {
          epoch: "f1",
          seq: 1,
          reset: true,
          entities: [machineEntity("forge", 1)] as Entity[],
        });
      });
      await flush();
      expect([getDraft("s1"), getCommitDraft("s1")]).toEqual(["half a message", "half a commit"]);
      expect([getDraft("s2"), getCommitDraft("s2")]).toEqual(["another", "another commit"]);
      act(() => fake.setState(connectedState(3)));
      await act(async () => {
        fake.subscribed(3, {
          epoch: "e2",
          seq: 1,
          reset: true,
          entities: [machineEntity("this", 1), project, sessionOf("s1")] as Entity[],
        });
      });
      await flush();
      expect([getDraft("s1"), getCommitDraft("s1")]).toEqual(["half a message", "half a commit"]);
      expect([getDraft("s2"), getCommitDraft("s2")]).toEqual(["", ""]);
    });

    test.each(["sent", "not sent yet"])(
      "gives up a start whose message is %s, and keeps its text",
      async (message) => {
        const { fake, source } = await renderDesktop();
        remember({ draft: "Hello" });
        let start!: ReturnType<typeof startNewSession>;
        act(() => {
          start = startNewSession(source, {
            project: "p1",
            agent: "fake",
            text: "Hello",
            mode: null,
            model: null,
            thinkingLevel: null,
          });
        });
        await act(async () => fake.replyTo("sessions.start", result({ session: sessionOf("s9") })));
        if (message === "sent") {
          await act(async () => fake.replyTo("sessions.send", result({})));
        }
        expect(getMemory()).toMatchObject({ starting: true });
        act(() => fake.setState(hostKeyChanged));
        await act(() => start);
        expect(getMemory()).toMatchObject({ starting: false, draft: "Hello" });
      },
    );

    test("opens no conversation when the machine was left with none open", async () => {
      const harness = await renderDesktop({ sessions: ["s1"] });
      act(() => showView({ kind: "session", id: "s1" }));
      act(() => showView({ kind: "new" }));
      await leaveAndReturn(harness, { connection: 2, sessions: ["s1"] });
      expect(currentView(getHistory())).toEqual({ kind: "new" });
    });

    test("opens no conversation the machine no longer has", async () => {
      const harness = await renderDesktop({ sessions: ["s1", "s2"] });
      act(() => showView({ kind: "session", id: "s2" }));
      await leaveAndReturn(harness, { connection: 2, sessions: ["s1"] });
      expect(currentView(getHistory())).toEqual({ kind: "new" });
    });

    test("opens no conversation over a view the person went on to", async () => {
      const harness = await renderDesktop({ sessions: ["s1", "s2"] });
      act(() => showView({ kind: "session", id: "s2" }));
      await leaveAndReturn(harness, {
        connection: 2,
        sessions: ["s1", "s2"],
        meanwhile: () => showView({ kind: "session", id: "s1" }),
      });
      expect(currentView(getHistory())).toEqual({ kind: "session", id: "s1" });
    });

    test("opens nothing on a machine other than the one whose conversation it remembered", async () => {
      const { fake, machines } = await renderDesktop({ sessions: ["s1"] });
      const forgeConnected = sshState(forgeId, {
        state: "connected",
        connection: 1,
        server: { name: "whaleshark-server", version: "0.0.0" },
        protocol: 1,
        features: [],
      });
      const forgeList = [localSummary(), sshSummary(forgeId, "Forge", forgeConnected)];
      act(() => machines.set(forgeList));
      act(() => fake.setState(forgeConnected));
      await act(async () => {
        fake.subscribed(1, {
          epoch: "f1",
          seq: 1,
          reset: true,
          entities: [machineEntity("forge", 1), project, sessionOf("s1")] as Entity[],
        });
      });
      await flush();
      act(() => showView({ kind: "session", id: "s1" }));
      act(() => fake.setState(connectedState(2)));
      await act(async () => {
        fake.subscribed(2, {
          epoch: "e2",
          seq: 1,
          reset: true,
          entities: [machineEntity("this", 1), project, sessionOf("s1")] as Entity[],
        });
      });
      await flush();
      expect(currentView(getHistory())).toEqual({ kind: "new" });
      await act(async () => {
        fake.changed(2, "e2", 1, 2, [machineEntity("renamed", 2)]);
      });
      await flush();
      expect(currentView(getHistory())).toEqual({ kind: "new" });
    });
  });

  test("disconnecting or deleting a saved connection drops drafts and cancels uploads", async () => {
    const { machines } = await renderDesktop();
    const controller = new AbortController();
    const draft = draftFor("a", forgeId);
    draft.update({
      text: "private",
      chips: [{ state: "uploading", controller, file: { name: "note", size: 1, kind: "file" } }],
    });
    draftFor("", forgeId).update({ text: "other" });
    setDraft("a", "local");
    act(() =>
      machines.set([localSummary(), sshSummary(forgeId, "Forge", undefined, { active: false })]),
    );
    expect(draftFor("a", forgeId)).not.toBe(draft);
    expect(controller.signal.aborted).toBe(true);
    draftFor("a", forgeId).update({ text: "other" });
    act(() => machines.set([localSummary()]));
    expect(controller.signal.aborted).toBe(true);
    expect(draftFor("a", forgeId).occupied).toBe(false);
    expect(draftFor("", forgeId).occupied).toBe(false);
    expect(getDraft("a")).toBe("local");
  });
});
