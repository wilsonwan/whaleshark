import { act, fireEvent, renderHook, screen, waitFor, within } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { createMachinesStore } from "./store";
import { createGitStore } from "../git/store";
import { getOverlays, openPalette, reviewClone } from "../shell/overlays";
import { toggleBottom } from "../layout/layout";
import { draftFor } from "../composer/drafts";
import { noMachine } from "../desktop/server";
import { cleanupTarget } from "../sessions/current";
import { plan, proposal } from "../test/cleanup";
import { PageTabs } from "../pages/tabs";
import { allSummary, directorySummary } from "../connection/status";
import { getMemory } from "../new-session/memory";
import { startNewSession } from "../new-session/start";
import { useCloudRequests } from "../dictation/cloud-actions";
import { createMockDictationSource } from "../dictation/mock-source";
import { currentView, getHistory } from "../history/history";
import { ok, failed, type Outcome } from "../sessions/project-actions";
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
} from "../test/server";
import { createWorkspace } from "./workspace";

const row = (key: string) =>
  document.querySelector<HTMLButtonElement>('button[data-row-id="' + key + '"]');
const button = (name: string) => screen.getByRole("button", { name });
const build = "000000000001";
const view = () => currentView(getHistory());
async function chooseMachine(user: ReturnType<typeof renderApp>["user"], name: RegExp) {
  await user.click(screen.getByRole("combobox", { name: "Connection" }));
  await user.click(await screen.findByRole("option", { name }));
}

test("a limit to one connection filters the sidebar alone without leaving a conversation or moving its recording", async () => {
  const workspace = createWorkspace({});
  const { user } = renderApp({ workspace });
  await machinesConnected(workspace.source, 2);
  expect(button("Connections: Sample data")).toBeTruthy();
  const state = workspace.source.getState()!;
  expect(state.machines.map((m) => m.name)).toEqual(["workstation", "build-linux", "vps-eu"]);
  expect(state.projects.filter((p) => p.name === "whaleshark").length).toBeGreaterThan(1);
  const stale = row("000000000002/s03")!;
  expect(stale.textContent).toContain("On vps-eu, Reconnecting, last known");
  expect(stale.className).toContain("text-muted");
  const id = build + "/s05";
  const entry = row(id)!;
  expect(entry.getAttribute("aria-label")).not.toContain("build-linux");
  expect(document.getElementById(entry.getAttribute("aria-describedby")!)?.textContent).toContain(
    "On build-linux, Connected",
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
  act(() => workspace.store.desktop.choose("local"));
  expect(row(id)).toBeNull();
  expect(row("000000000002/s03")).toBeTruthy();
  expect(row(build + "/s02")).toBeTruthy();
  expect(getHistory()).toBe(history);
  expect(cancel).not.toHaveBeenCalled();
  expect(button("Dictate").getAttribute("aria-pressed")).toBe("true");
  await user.click(button("Dictate"));
  await user.click(button("Settings"));
  await user.click(button("Projects"));
  const projects = [...document.querySelectorAll<HTMLElement>("[data-project-id]")];
  expect(projects.length).toBeGreaterThan(0);
  expect(new Set(projects.map((p) => p.dataset.projectId!.split("/")[0])).size).toBe(3);
  await user.keyboard("{Escape}");
  await user.click(button("Show sessions from all connections"));
  expect(row(id)).toBeTruthy();
  expect(view()).toEqual({ kind: "session", id });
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

test("a link loss keeps a disabled conversation and retirement prunes its history and draft", async () => {
  const { user, b, local, remote, machines } = await desktopApp();
  await user.click(row(key)!);
  expect(view()).toEqual({ kind: "session", id: key });
  act(() => draftFor(key, forgeId).update({ text: "remote draft" }));
  const lost = sshState(forgeId, { state: "unavailable", connectedBefore: true, message: "lost" });
  act(() => {
    b.setState(lost);
    machines.set([local, { ...remote, state: lost }]);
  });
  await screen.findByText("Forge is not connected");
  await waitFor(() => expect(row(key)?.textContent).toContain("Reconnecting, last known"));
  expect(screen.getByPlaceholderText("Send a message").hasAttribute("readonly")).toBe(true);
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
  for (const method of ["files.list", "files.read", "files.search", "git.status"]) {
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

test.each(["allow", "withdraw"])(
  "%s finishes on its original provider after leaving Settings",
  async (action) => {
    const voice = () => createMockDictationSource({ ticker: () => () => {} });
    const a = voice(),
      b = voice();
    const answer = deferred<Outcome<void>>();
    const { result, rerender } = renderHook((source) => useCloudRequests(source), {
      initialProps: b,
    });
    const local = vi.spyOn(a, "configure"),
      remote = vi.spyOn(b, "configure");
    const target = "openai";
    const given = action === "allow";
    const after = given ? target : "local";
    const consent = vi.spyOn(b, "consent").mockReturnValue(answer.promise);
    let request: Promise<void>;
    act(() => {
      request = result.current.run(
        "consent",
        target,
        () => b.consent({ provider: target, given }),
        after,
      );
    });
    rerender(a);
    expect(result.current.pending).toBe(false);
    rerender(b);
    expect(result.current.pending).toBe(true);
    rerender(a);
    await act(async () => {
      answer.resolve(ok(undefined));
      await request;
    });
    expect(consent).toHaveBeenCalledWith({ provider: target, given });
    expect(remote).toHaveBeenCalledWith({ provider: after });
    remote.mockClear();
    expect(local).not.toHaveBeenCalled();
    rerender(b);
    const later = deferred<Outcome<void>>();
    act(() => {
      request = result.current.run("consent", target, () => later.promise, "local");
    });
    rerender(a);
    await act(async () => {
      await b.configure({ provider: "groq" });
      later.resolve(ok(undefined));
      await request;
    });
    expect(remote).not.toHaveBeenCalledWith({ provider: "local" });
  },
);

test.each(["success", "failure"])(
  "returning to Forge ignores the earlier agent listing's late %s on the same connection",
  async (reply) => {
    const { b, user } = await desktopApp();
    await chooseMachine(user, /^Forge/);
    expect(b.waiting()).toContain("agents.list");
    await chooseMachine(user, /^This computer/);
    await chooseMachine(user, /^Forge/);
    await act(async () =>
      b.replyTo(
        "agents.list",
        reply === "success"
          ? result({ agents: [agent("old", "Abandoned agent")] })
          : { outcome: "error", code: "failed", message: "Abandoned failure" },
      ),
    );
    expect(screen.queryByText(/Abandoned/)).toBeNull();
    expect(pickerName()).toContain("Loading agents");
    await act(async () =>
      b.replyTo("agents.list", result({ agents: [agent("new", "Current agent")] })),
    );
    expect(pickerName()).toContain("Current agent");
  },
);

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

test("page keys keep a whole session in the tab and only its suffix in the isolated read", () => {
  const desktop = {
    open: vi.fn(),
    close: vi.fn(),
    place: vi.fn(),
    focus: vi.fn(),
    shortcuts: vi.fn(),
    onChange: vi.fn(),
  };
  const tabs = new PageTabs(forgeId, key, desktop, raw);
  tabs.show({ page: "page", title: "Chart", removed: false });
  const tab = tabs.snapshot()[0]!;
  tabs.load(tab);
  expect(tab.value).toContain(key);
  expect(desktop.open).toHaveBeenCalledWith(
    expect.objectContaining({ machine: forgeId, session: raw, page: "page" }),
  );
  tabs.close(tab);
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

test("a retry cannot reopen on a route replaced in the same update", async () => {
  const { workspace, machines, local, remote } = await desktopApp();
  const original = workspace.source.forMachine!("local");
  act(() => {
    reviewClone({ url: "https://example.test/a.git", parent: "/work", name: "a" }, original);
    machines.set([{ ...local, route: 2 }, remote]);
  });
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

test("Enter leaves an offline draft untouched", async () => {
  const { user, workspace, b } = await desktopApp();
  await user.click(row(key)!);
  const send = vi.spyOn(workspace.source.forMachine!(forgeId), "send");
  const draft = draftFor(key, forgeId);
  act(() => {
    draft.update({ text: "   hello   " });
    b.setState(lost());
  });
  await screen.findByText("Forge is not connected");
  fireEvent.keyDown(screen.getByPlaceholderText("Send a message"), { key: "Enter" });
  expect(send).not.toHaveBeenCalled();
  expect(draft.read().text).toBe("   hello   ");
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

test("the page provider opens the raw session suffix on its machine", async () => {
  const { user, b, pages } = await desktopApp();
  await user.click(row(key)!);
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

test("the terminal pane lists the raw session suffix on its machine", async () => {
  const { user, b, a } = await desktopApp();
  await user.click(row(key)!);
  act(() => toggleBottom());
  await waitFor(() =>
    expect(b.requests.find((r) => r.method === "terminals.list")?.params).toEqual({
      target: { session: raw },
      watch: true,
    }),
  );
  expect(a.waiting()).not.toContain("terminals.list");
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
  expect(description()).toContain("On Forge, Connected");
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

test("the sample keeps launchers, queued senders and question handlers on their sessions' machines", async () => {
  const workspace = createWorkspace({});
  const { user } = renderApp({ workspace });
  await machinesConnected(workspace.source, 2);
  const sessions = () => workspace.source.getState()!.sessions;
  const first = sessions().find((s) => s.id.endsWith("/s01"))!;
  await user.click(row(first.id)!);
  await screen.findByRole("button", { name: "Open session Set up the workspace" });
  const entries = await workspace.source.queue(first.id);
  expect(entries.ok && entries.value.map((entry) => entry.from?.session)).toEqual([
    first.machine + "/s09",
    first.machine + "/s05",
  ]);
  for (const id of ["s09", "s05", "s20"])
    expect(sessions().some((s) => s.id === first.machine + "/" + id)).toBe(true);
  const handled = sessions().find((s) => s.id.endsWith("/s06"))!;
  expect(sessions().some((s) => s.id === handled.machine + "/s02")).toBe(true);
  expect(handled.startedBy).toBe(handled.machine + "/s02");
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

test("sample data moves an idle session and shows its branch and remaining paths", async () => {
  const workspace = createWorkspace({});
  const { user } = renderApp({ workspace });
  await waitFor(() => expect(row("local/s10")).toBeTruthy());
  fireEvent.contextMenu(row("local/s10")!);
  await user.click(await screen.findByRole("menuitem", { name: "Move to worktree…" }));
  await user.type(screen.getByRole("textbox", { name: "Branch" }), "sample-topic{Enter}");
  await screen.findByText("Moved 3 paths into the worktree.");
  expect(screen.getByText("vendor/theme")).toBeTruthy();
  expect(screen.getByText("docs/guide.md")).toBeTruthy();
  await waitFor(() => expect(row("local/s10")?.textContent).toContain("sample-topic"));
  expect(await workspace.tools.get("local")!.git.status("local/s10")).toMatchObject({
    ok: true,
    value: { repository: { branch: "sample-topic" } },
  });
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
