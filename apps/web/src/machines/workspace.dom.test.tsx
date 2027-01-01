import { folderCommandId } from "../commands";
import { readBrowser, useBrowserMark } from "../browser";
import { readSavedSetting, writeSavedSetting } from "../saved-settings";
import {
  act,
  cleanup,
  fireEvent,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { expect, test, vi, beforeEach, describe } from "vite-plus/test";
import { showToolsTab } from "../shell";
import { toolItem } from "../test/timeline";
import { resetOverlays } from "../shell/overlays";
import { getLayout, toggleBottom } from "../layout/layout";
import { draftFor, getDraft, resetDrafts, setDraft } from "../composer/drafts";
import { type ServerState } from "../desktop/server";
import { cleanupTarget } from "../sessions/current";
import { plan, proposal } from "../test/cleanup";
import { allSummary, directorySummary } from "../connection";
import { getMemory, newMachine, remember, resetNewSession } from "../new-session/memory";
import { chooseTarget, startNewSession } from "../new-session/start";
import { keepTried } from "../composer";
import { currentView, getHistory, showView } from "../history/history";
import { appFailures, ok, failed, missingMachine, openPlaceKey } from "../sessions";
import { renderApp } from "../test/app";
import { machinesConnected } from "../test/connections";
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
import { createWorkspace } from "./workspace";
import { savedSettingsFeature, type Entity, suggestNameFeature } from "@whaleshark/protocol";
import { type Desktop } from "../desktop/desktop";
import { getCommitDraft, resetCommitDrafts, setCommitDraft } from "../git/drafts";
import { createServerSource } from "../sessions/server-source";
import { type MachineSummary } from "./interface";

const row = (key: string) =>
  document.querySelector<HTMLButtonElement>('button[data-row-id="' + key + '"]');
const button = (name: string) => screen.getByRole("button", { name });
const build = "000000000001";
const view = () => currentView(getHistory());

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

test("the sample computers offer deletion in the archive", async () => {
  const workspace = createWorkspace({});
  const { user } = renderApp({ workspace });
  await machinesConnected(workspace.source, 2);
  await user.click(screen.getByRole("button", { name: /^Archived/ }));
  const session = await screen.findByRole("button", { name: /^Prototype the command palette/ });
  fireEvent.contextMenu(session);
  expect(await screen.findByRole("menuitem", { name: "Delete" })).toBeDefined();
});

test("while the sidebar is limited, the palette offers the other choices and the settings still cover every connection", async () => {
  const workspace = createWorkspace({});
  const { user } = renderApp({ workspace });
  await machinesConnected(workspace.source, 2);
  act(() => workspace.store!.desktop.choose("local"));
  await waitFor(() => expect(notice()?.textContent).toContain("Only workstation"));
  expect(await search(user, "show sessions from")).toEqual([
    "Show sessions from all connections",
    "Show sessions from build-linux",
    "Show sessions from vps-eu",
  ]);
  await user.keyboard("{Escape}");
  await user.click(button("Settings"));
  await user.click(button("Folders"));
  const projects = [...document.querySelectorAll<HTMLElement>("[data-project-id]")];
  expect(projects.length).toBeGreaterThan(0);
  expect(
    new Set(projects.flatMap((p) => p.dataset.projectId!.split(" ").map((id) => id.split("/")[0])))
      .size,
  ).toBe(3);
  await user.click(
    within(screen.getByRole("navigation", { name: "Settings pages" })).getByRole("button", {
      name: "Connections",
    }),
  );
  const connections = within(await screen.findByRole("group", { name: "Connections" }));
  expect(connections.queryByText("Local")).toBeNull();
});

test("the palette limits the sidebar to one connection without leaving a conversation or moving its recording, and the sidebar ends it", async () => {
  writeSavedSetting("dictation.computer", build);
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
  expect(within(stale).getByTitle("vps-eu is not connected")).toBeTruthy();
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
  expect(button("Stop dictation")).toBeTruthy();
  await user.click(button("Stop dictation"));
  await user.click(button("Show all"));
  await waitFor(() => expect(notice()).toBeNull());
  expect(row(id)).toBeTruthy();
  expect(view()).toEqual({ kind: "session", id });
  expect(document.activeElement).toBe(button("Search"));
});

test("the computers in the filter window and the switch to one connection are one choice", async () => {
  const workspace = createWorkspace({});
  const { user } = renderApp({ workspace });
  await machinesConnected(workspace.source, 2);
  const choose = vi.spyOn(workspace.store!.desktop, "choose");
  act(() => workspace.store!.desktop.choose(build));
  await waitFor(() => expect(notice()?.textContent).toContain("Only build-linux"));
  await user.click(button("Sort and filter"));
  const computers = within(await screen.findByRole("group", { name: "Computers" }));
  const pressed = () =>
    computers.getAllByRole("button", { pressed: true }).map((computer) => computer.textContent);
  expect(pressed()).toEqual(["build-linux"]);
  await user.click(computers.getByRole("button", { name: "vps-eu" }));
  await waitFor(() => expect(notice()?.textContent).toContain("Only build-linux, vps-eu"));
  expect(choose).toHaveBeenLastCalledWith(null);
  expect(pressed()).toEqual(["build-linux", "vps-eu"]);
});

test("switching computers in the palette overrides the sidebar choice in every section", async () => {
  const workspace = createWorkspace({});
  const { user } = renderApp({ workspace });
  await machinesConnected(workspace.source, 2);
  await user.click(button("Sort and filter"));
  const computers = within(await screen.findByRole("group", { name: "Computers" }));
  await user.click(computers.getByRole("button", { name: "workstation" }));
  await user.keyboard("{Escape}");
  expect(row("local/s07")).toBeTruthy();
  expect(row(build + "/s08")).toBeNull();

  await search(user, "show sessions from");
  await user.click(screen.getByRole("option", { name: "Show sessions from build-linux" }));
  await waitFor(() => expect(notice()?.textContent).toContain("Only build-linux"));
  expect(row("local/s07")).toBeNull();
  expect(row(build + "/s08")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: /^Snoozed/ }));
  expect(row(build + "/s17")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: /^Archived/ }));
  await waitFor(() => expect(row(build + "/s20")).toBeTruthy());
});

test("without several connections there is nothing to choose", async () => {
  const { user } = renderApp();
  expect(await search(user, "show sessions from")).toEqual([]);
  expect(notice()).toBeNull();
});

const raw = "s/1",
  key = forgeId + "/" + raw;
async function desktopApp(
  features: string[] = [],
  commands?: { name: string; line: string }[],
  both = false,
  browser?: Desktop["browser"],
) {
  const local = localSummary(both ? connectedState(1, "1", features) : undefined);
  const remote = sshSummary(
    forgeId,
    "Forge",
    connectedState(1, "1", features, forgeId),
    browser ? { route: 1 } : {},
  );
  const machines = fakeMachines([local, remote]);
  const a = fakeServer(local.state),
    b = fakeServer(remote.state);
  machines.part.server = (id) => (id === "local" ? a.server : b.server);
  const pages = {
    open: vi.fn(),
    close: vi.fn(),
    whole: vi.fn(),
    style: vi.fn(),
    shortcuts: vi.fn(),
    capture: vi.fn(),
    element: vi.fn(),
    onChange: () => () => {},
  };
  const desktop = { server: a.server, machines: machines.part, pages, browser };
  const workspace = createWorkspace(desktop);
  const { user } = renderApp({ desktop, workspace });
  await waitFor(() => expect(b.waiting()).toContain("directory.subscribe"));
  await act(async () => {
    for (const fake of [b, a]) {
      const canWriteTitles = features.includes(suggestNameFeature) && fake === b;
      fake.replyTo(
        "agents.list",
        result({
          agents: [{ ...agent("fake", "Fake"), ...(canWriteTitles && { canWriteTitles }) }],
        }),
      );
      const settings: Entity[] = canWriteTitles
        ? [
            {
              kind: "settings",
              id: "machine",
              seq: 1,
              data: { defaultPermissionMode: "ask", defaultProjectTrust: "ask", titleWriter: null },
            },
          ]
        : [];
      fake.subscribed(1, {
        epoch: "e",
        seq: 1,
        reset: true,
        entities: [
          machine("server", 1),
          {
            kind: "project",
            id: "p1",
            seq: 1,
            data: {
              name: "Same",
              path: "/same",
              ...((both || fake === b) && commands && { commands }),
            },
          },
          sessionEntity(raw, 1),
          ...settings,
        ],
      });
    }
  });
  await machinesConnected(workspace.source, 2);
  return { workspace, user, a, b, local, remote, machines, pages };
}

test("Return keeps a draft on two lines when a remote connection drops and comes back", async () => {
  const { user, b, local, remote, machines } = await desktopApp();
  await user.click(row(key)!);
  act(() => writeSavedSetting("composer.returnKey", "newline"));
  const field = screen.getByPlaceholderText<HTMLTextAreaElement>(/^Message /);
  await user.type(field, "First");
  const lost = sshState(forgeId, { state: "unavailable", connectedBefore: true, message: "lost" });
  act(() => {
    b.setState(lost);
    machines.set([local, { ...remote, state: lost }]);
  });
  await screen.findByText("Waiting for connection");
  await user.keyboard("{Enter}second");
  expect(field.value).toBe("First\nsecond");
  act(() => {
    b.setState(remote.state);
    machines.set([local, remote]);
  });
  await act(async () => b.subscribed(1, { epoch: "e", seq: 1, reset: false, entities: [] }));
  expect(b.waiting()).not.toContain("sessions.send");
  expect(field.value).toBe("First\nsecond");
});

test.each([false, true])(
  "Enter follows the shared choice on the remote session (offline: %s)",
  async (offline) => {
    const { user, a, b, machines, local, remote, workspace } = await desktopApp([
      savedSettingsFeature,
    ]);
    act(() => b.changed(1, "e", 1, 2, [sessionEntity(raw, 2, { state: "working" })]));
    await user.click(row(key)!);
    await act(async () => {
      b.replyTo(
        "agents.list",
        result({
          agents: [{ ...agent("fake", "Fake"), capabilities: { steer: true } }],
        }),
      );
    });
    const field = await screen.findByPlaceholderText(/^Message /);
    await user.type(field, "Later");
    expect(button("Send now")).toBeTruthy();
    act(() => writeSavedSetting("sessions.waitForEnd", true));
    expect(button("Send when done")).toBeTruthy();
    if (offline) {
      const lost = sshState(forgeId, {
        state: "unavailable",
        connectedBefore: true,
        message: "lost",
      });
      act(() => {
        b.setState(lost);
        machines.set([local, { ...remote, state: lost }]);
      });
      await screen.findByText("Waiting for connection");
      await machinesConnected(workspace.source, 1);
    }
    fireEvent.keyDown(field, { key: "Enter" });
    if (offline) {
      expect(b.waiting()).not.toContain("sessions.send");
      act(() => {
        b.setState(remote.state);
        machines.set([local, remote]);
      });
      await act(async () => b.subscribed(1, { epoch: "e", seq: 2, reset: false, entities: [] }));
    }
    await waitFor(() =>
      expect(b.requests.find(({ method }) => method === "sessions.send")?.params).toMatchObject({
        session: raw,
        text: "Later",
        delivery: "queue",
      }),
    );
    expect(a.waiting()).not.toContain("sessions.send");
    await act(async () => b.replyTo("sessions.send", result({})));
  },
);

test("an offline message lost before the timeline catches up stays uncertain", async () => {
  const { user, b, local, remote, machines, workspace } = await desktopApp();
  await user.click(row(key)!);
  await act(async () =>
    b.replyTo(
      "timeline.subscribe",
      result({ epoch: "e", seq: 1, reset: true, older: false, items: [] }),
    ),
  );
  const source = workspace.source.forMachine!(forgeId);
  const send = vi.spyOn(source, "send").mockResolvedValue(failed(appFailures.connection_lost));
  vi.spyOn(source, "queue").mockResolvedValue(ok([]));
  vi.spyOn(source, "fetchTimeline").mockResolvedValue({
    hasOlder: false,
    items: [{ kind: "user", id: "other", seq: 2, rev: 2, time: Date.now(), text: "Continue" }],
  });
  const lost = sshState(forgeId, { state: "unavailable", connectedBefore: true, message: "lost" });
  act(() => {
    b.setState(lost);
    machines.set([local, { ...remote, state: lost }]);
  });
  await screen.findByText("Waiting for connection");
  await machinesConnected(workspace.source, 1);
  const field = screen.getByPlaceholderText(/^Message /);
  fireEvent.change(field, { target: { value: "Continue" } });
  fireEvent.keyDown(field, { key: "Enter" });
  act(() => {
    b.setState(remote.state);
    machines.set([local, remote]);
  });
  await act(async () => b.subscribed(1, { epoch: "e", seq: 1, reset: false, entities: [] }));
  expect(await screen.findByText("May not have arrived")).toBeTruthy();
  expect(send).toHaveBeenCalledOnce();
});

test("only a connected workspace can load a managed app", async () => {
  const app = "aab164ff-c062-4f74-9def-947abd645e13";
  const sample = createWorkspace({});
  try {
    expect((await sample.source.mcpApp!({ session: "local/s07", app })).ok).toBe(false);
  } finally {
    sample.close();
  }
  const { workspace, a, b } = await desktopApp(["mcp-apps"]);
  const answer = workspace.source.mcpApp!({ session: key, app });
  await waitFor(() => expect(b.waiting()).toContain("mcp.app"));
  expect(a.waiting()).not.toContain("mcp.app");
  b.replyTo("mcp.app", result({ html: "<p>Hello</p>" }));
  expect(await answer).toEqual({ ok: true, value: { html: "<p>Hello</p>" } });
  const call = workspace.source.mcpApp!({
    session: key,
    app,
    call: { name: "export", arguments: {} },
  });
  await waitFor(() => expect(b.waiting()).toContain("mcp.app"));
  expect(b.requests.findLast((r) => r.method === "mcp.app")?.options).toMatchObject({
    timeoutMs: 330_000,
  });
  b.replyTo("mcp.app", result({ result: { content: [] } }));
  expect((await call).ok).toBe(true);
});

test("Find in Changes is available in the sample workspace", async () => {
  const workspace = createWorkspace({});
  const { user } = renderApp({ workspace });
  await machinesConnected(workspace.source, 2);
  await user.click(row("local/s07")!);
  act(() => showToolsTab("changes"));
  await user.click(await screen.findByRole("button", { name: "Collapse all" }));
  await user.keyboard("{Control>}f{/Control}");
  expect(document.activeElement).toBe(screen.getByLabelText("Find in changes"));
});

test("Find in Changes uses the other computer's edits", async () => {
  const { user, a, b } = await desktopApp();
  await user.click(row(key)!);
  act(() => showToolsTab("changes"));
  await waitFor(() => expect(b.waiting()).toContain("timeline.subscribe"));
  expect(a.waiting()).not.toContain("timeline.subscribe");
  const item = toolItem(1, {
    kind: "edit",
    changes: [
      {
        path: "remote.txt",
        change: "added",
        binary: false,
        hunks: [{ oldStart: 0, newStart: 1, lines: [{ kind: "added", text: "from there" }] }],
      },
    ],
  });
  await act(async () =>
    b.replyTo(
      "timeline.subscribe",
      result({ epoch: "e", seq: 1, reset: true, items: [item], older: false }),
    ),
  );
  const panel = within(await screen.findByRole("tabpanel"));
  await user.click(panel.getByRole("button", { name: "Collapse all" }));
  await user.keyboard("{Control>}f{/Control}there");
  await panel.findByText("1 of 1");
  expect(panel.getByText("there", { selector: "mark" })).toBeTruthy();
});

test("the session menu uses the writer on the computer that owns the session", async () => {
  const { user, a, b } = await desktopApp([suggestNameFeature]);
  await user.click(row(key)!);
  await user.click(button("Session menu"));
  await user.click(await screen.findByRole("menuitem", { name: "Suggest a new name" }));
  const method = "sessions.suggestName";
  expect(a.requests.some((request) => request.method === method)).toBe(false);
  expect(
    b.requests.filter((request) => request.method === method).map((request) => request.params),
  ).toEqual([{ session: raw, title: `Title ${raw}` }]);
  await act(async () => b.replyTo(method, result({ title: "After" })));
  expect(await screen.findByRole("button", { name: "Undo" })).toBeTruthy();
});

test("a saved archived conversation opens when its computer is discovered after reload", async () => {
  const id = forgeId + "/old";
  sessionStorage.setItem(openPlaceKey, JSON.stringify({ kind: "session", id }));
  const { b } = await desktopApp();
  expect(b.requests.filter((r) => r.method === "sessions.get").map((r) => r.params)).toEqual([
    { sessions: ["old"] },
  ]);
  await act(async () =>
    b.replyTo(
      "sessions.get",
      result({
        epoch: "e",
        sessions: [archivedEntity("old", 1, 1)],
        missing: [],
      }),
    ),
  );
  await waitFor(() => expect(view()).toEqual({ kind: "session", id }));
});

test("a commit message survives disconnect and reconnect until the computer is removed", async () => {
  const { machines, local, remote, b } = await desktopApp();
  setCommitDraft(key, "Half written");
  act(() => machines.set([local, { ...remote, active: false }]));
  expect(row(key)).toBeNull();
  act(() => machines.set([local, remote]));
  await waitFor(() => expect(b.waiting()).toContain("directory.subscribe"));
  await act(async () =>
    b.subscribed(1, { epoch: "e", seq: 1, reset: true, entities: [sessionEntity(raw, 1)] }),
  );
  await waitFor(() => expect(row(key)).toBeTruthy());
  expect(getCommitDraft(key)).toBe("Half written");
  act(() => machines.set([local, { ...remote, active: false }]));
  act(() => machines.set([local]));
  expect(getCommitDraft(key)).toBe("");
});

test("reconnecting checks a missing browser mark before discarding it", async () => {
  const browser = readBrowser({
    onChange: () => {},
    onView: () => {},
    request({ action }: { action: string }) {
      if (action === "picture") return "data:image/jpeg;base64,AAAA";
      if (action === "status")
        return {
          machine: forgeId,
          session: raw,
          route: 1,
          view: 1,
          load: 1,
          state: "loaded",
          address: "http://localhost:5173/",
          title: "Shop",
          back: false,
          forward: false,
          pointing: true,
        };
    },
  });
  const { machines, local, remote, b, workspace, user } = await desktopApp(
    [],
    undefined,
    false,
    browser,
  );
  const { result: saved } = renderHook(() => useBrowserMark(key));
  await user.click(row(key)!);
  act(() => showToolsTab("browser"));
  await act(async () => {
    for (const method of b.waiting()) {
      if (method === "agents.list")
        b.replyTo(
          method,
          result({
            agents: [{ ...agent("fake", "Fake"), capabilities: { steer: false, images: true } }],
          }),
        );
    }
  });
  await user.click(await screen.findByRole("button", { name: "Point at something" }));
  await screen.findByRole("button", { name: "Mark a place" });
  const mark = saved.current.mark!;
  const box = { x: 0.5, y: 0.5, width: 0.1, height: 0.1 };
  act(() => {
    mark.comment.update({ text: "Move up" });
    mark.replace([
      { element: { ...box, id: 1, role: "button", text: "Buy", selector: "#buy", changes: [] } },
      { region: { ...box, y: 0.7 } },
    ]);
  });
  act(() => machines.set([local, { ...remote, active: false }]));
  act(() => machines.set([local, remote]));
  await waitFor(() => expect(b.waiting()).toContain("directory.subscribe"));
  await act(async () =>
    b.subscribed(1, { epoch: "e", seq: 2, reset: true, entities: [machineEntity("forge", 2)] }),
  );
  await machinesConnected(workspace.source, 2);
  expect(saved.current.mark?.comment.read().text).toBe("Move up");
  expect(saved.current.mark?.marks).toHaveLength(2);
  expect(b.waiting()).toContain("sessions.get");
  await act(async () =>
    b.replyTo("sessions.get", result({ epoch: "e", sessions: [], missing: [raw] })),
  );
  await waitFor(() => expect(saved.current.mark).toBeUndefined());
});

test("an archived session keeps its commit through reconnect and unarchive until deletion", async () => {
  const { machines, local, remote, b, workspace } = await desktopApp();
  const gone = forgeId + "/gone";
  act(() => b.changed(1, "e", 1, 2, [sessionEntity("gone", 2)]));
  await waitFor(() => expect(row(gone)).toBeTruthy());
  setCommitDraft(gone, "Deleted while disconnected");
  setCommitDraft(key, "Half written");
  act(() => machines.set([local, { ...remote, active: false }]));
  act(() => machines.set([local, remote]));
  await waitFor(() => expect(b.waiting()).toContain("directory.subscribe"));
  await act(async () =>
    b.subscribed(1, {
      epoch: "e",
      seq: 2,
      reset: true,
      entities: [
        { kind: "machine", id: "machine-1", seq: 2, data: { name: "server", archivedSessions: 2 } },
      ],
    }),
  );
  await machinesConnected(workspace.source, 2);
  expect(getCommitDraft(key)).toBe("Half written");
  await act(async () =>
    b.replyTo(
      "sessions.get",
      result({
        epoch: "e",
        sessions: [archivedEntity(raw, 2, 1)],
        missing: ["gone"],
      }),
    ),
  );
  await waitFor(() => expect(getCommitDraft(gone)).toBe(""));
  act(() => b.changed(1, "e", 2, 3, [sessionEntity(raw, 3)]));
  await waitFor(() => expect(row(key)).toBeTruthy());
  expect(getCommitDraft(key)).toBe("Half written");
  act(() => b.changed(1, "e", 3, 4, [archivedEntity(raw, 4, 1)]));
  act(() =>
    b.changed(1, "e", 4, 5, [
      {
        kind: "machine",
        id: "machine-1",
        seq: 5,
        data: { name: "server", archivedSessions: 1, deletedSession: raw },
      },
    ]),
  );
  await waitFor(() => expect(getCommitDraft(key)).toBe(""));
});

test("what is sent while a link is lost waits on the device and goes out once it is back, and retirement prunes its history and draft", async () => {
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
  await screen.findByText("Waiting for connection");
  await waitFor(() => expect(row(key)?.textContent).toContain("reconnecting (last known state)"));
  const field = screen.getByPlaceholderText<HTMLTextAreaElement>(/^Message /);
  await user.type(field, "goes on");
  expect(button("Send").hasAttribute("data-disabled")).toBe(false);
  fireEvent.keyDown(field, { key: "Enter" });
  expect(field.value).toBe("");
  const waits = screen.getByRole("list", { name: "Messages that are not sent" });
  expect(waits.textContent).toContain("remote draft   goes on");
  expect(screen.getByText("Not sent yet")).toBeTruthy();
  expect(send).not.toHaveBeenCalled();
  act(() => {
    b.setState(remote.state);
    machines.set([local, remote]);
  });
  await act(async () => b.subscribed(1, { epoch: "e", seq: 1, reset: false, entities: [] }));
  await waitFor(() =>
    expect(send).toHaveBeenCalledExactlyOnceWith(key, "remote draft   goes on", "start"),
  );
  expect(screen.queryByRole("list", { name: "Messages that are not sent" })).toBeNull();
  act(() => {
    b.setState(lost);
    machines.set([local, { ...remote, state: lost }]);
  });
  await screen.findByText("Waiting for connection");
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

test("a new session is written while its connection is off, and is shown again after the app starts again", async () => {
  const first = await desktopApp();
  act(() => chooseTarget(forgeId, forgeId + "/p1"));
  act(() => showView({ kind: "new" }));
  const lost = sshState(forgeId, { state: "unavailable", connectedBefore: true, message: "lost" });
  act(() => {
    first.b.setState(lost);
    first.machines.set([first.local, { ...first.remote, state: lost }]);
  });
  const field = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
  await first.user.type(field(), "Later{Enter}");
  expect(field().value).toBe("Later");
  await waitFor(() =>
    expect(button("Send").getAttribute("aria-description")).toBe("Forge is not connected"),
  );
  expect(first.b.waiting()).not.toContain("sessions.start");
  const chosen = () => screen.getByRole("combobox", { name: "Folder" });
  expect(chosen().textContent).toContain("Same");
  expect(chosen().hasAttribute("data-disabled")).toBe(true);
  expect(screen.getByRole("region", { name: "Connection" }).textContent).toContain("Forge");
  expect(screen.queryByText("Waiting for connection")).toBeNull();
  const connecting = sshState(forgeId, { state: "connecting" });
  act(() => {
    first.b.setState(connecting);
    first.machines.set([first.local, { ...first.remote, state: connecting }]);
  });
  await screen.findByText("Waiting for connection");
  expect(chosen().textContent).toContain("Same");
  cleanup();
  resetDrafts();
  await desktopApp();
  await waitFor(() => expect(field().value).toBe("Later"));
  expect(newMachine()).toBe(forgeId);
  expect(screen.getByRole("combobox", { name: "Folder" }).textContent).toContain("Same");
});

test("Git, pull requests, Files, folders, uploads, fresh agents and setup use the owner's part", async () => {
  const { workspace, a, b } = await desktopApp();
  const { git, files } = workspace.tools.get(forgeId)!;
  const source = workspace.source.forMachine!(forgeId);
  const before = a.requests.length;
  expect(await files.list("local/" + raw)).toEqual(failed(missingMachine));
  expect(await git.status("local/" + raw)).toEqual(failed(missingMachine));
  const after = { group: 3, path: "a" };
  void git.status(key, after);
  expect(b.requests.find((r) => r.method === "git.status")?.params).toEqual({
    target: { session: raw },
    after,
  });
  void source.startGit({ session: key });
  void source.startGit({ project: key });
  expect(b.requests.filter((r) => r.method === "git.init").map((r) => r.params)).toEqual([
    { target: { session: raw } },
    { target: { project: raw } },
  ]);
  const fields = { owner: "sam", name: "garden", private: true };
  void git.owners(key);
  void git.putOnGitHub(key, fields);
  expect(b.requests.find((r) => r.method === "git.repositoryOwners")?.params).toEqual({
    target: { session: raw },
  });
  expect(b.requests.find((r) => r.method === "git.putOnGitHub")?.params).toEqual({
    target: { session: raw },
    ...fields,
  });
  const commit = "a".repeat(40);
  void git.commits(key, 50);
  void git.baseFiles(key, commit);
  void git.diff(key, { side: "commit", commit, path: "note" });
  void git.whitespaceOnly(key, { side: "commit", commit });
  expect(b.requests.find((r) => r.method === "git.commits")?.params).toEqual({
    target: { session: raw },
    offset: 50,
  });
  for (const method of ["git.baseFiles", "git.diff", "git.whitespaceOnly"])
    expect(b.requests.find((r) => r.method === method)?.params).toMatchObject({
      target: { session: raw },
      commit,
    });
  void git.baseFiles(key);
  const run = crypto.randomUUID();
  void git.fetch(key, run);
  void git.stop?.(run);
  expect(b.requests.find((r) => r.method === "git.fetch")?.params).toEqual({
    target: { session: raw },
    run,
  });
  expect(b.requests.find((r) => r.method === "git.stop")?.params).toEqual({ run });
  expect(b.requests.findLast((r) => r.method === "git.baseFiles")?.params).toEqual({
    target: { session: raw },
  });
  void git.branches(key);
  void git.switchBranch(key, { name: "fix", remote: null, inUse: false });
  void git.account();
  void git.getPullRequest(key);
  void files.find(key, "retry", true);
  expect(b.requests.find((r) => r.method === "files.find")?.params).toEqual({
    target: { session: raw },
    query: "retry",
    refresh: true,
  });
  void files.list(key);
  void files.read(key, "path", 0);
  void workspace.source.readPicture(key, { kind: "file", id: "map.svg", item: "v" });
  expect(b.requests.find((r) => r.method === "images.read")?.params).toEqual({
    source: { kind: "file", session: raw, path: "map.svg", version: "v" },
    svg: true,
  });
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
    "git.branches",
    "git.switchBranch",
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

test("the All connections dot follows the worst active state, including a directory that has not caught up", () => {
  const statuses = [
    ["needs-person", "Needs you to sign in"],
    ["incompatible", "The server needs an update"],
    ["unavailable", "Cannot be reached"],
    ["not-installed", "The server needs an update"],
    ["not-running", "The server is not running"],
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
      state: sshState("local", {
        state,
        reason: state === "needs-person" ? "auth" : "old",
        serverProtocol: 1,
        appProtocol: 2,
      }),
    },
  }));
  const live = summaries.at(-1)!;
  const syncing = { ...live, connection: { ...live.connection, live: false } };
  const old = { ...syncing, connection: { ...syncing.connection, tooOld: true } };
  expect(allSummary([live, syncing]).text).toBe("Syncing");
  expect(allSummary([syncing, old]).text).toBe("The server needs an update");
  for (const [index, [, text]] of statuses.entries()) {
    expect(allSummary(summaries.slice(index).reverse()).text).toBe(text);
    expect(allSummary(summaries.slice(index)).text).toBe(text);
  }
  expect(allSummary([syncing, summaries[4]!]).text).toBe("The server is not running");
  expect(allSummary([old, summaries[2]!]).text).toBe("Cannot be reached");
  expect(allSummary([summaries[4]!, old]).text).toBe("The server needs an update");
  const off = { ...summaries[0]!, active: false };
  expect(directorySummary(off).text).toBe("Not connected");
  expect(allSummary([off, live]).text).toBe("Connected");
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

test("a folder command only goes to the session on its own computer", async () => {
  const command = { name: "Build", line: "make" };
  const { user, b, a } = await desktopApp(["folder-commands"], [command]);
  await user.click(row(key)!);
  await user.click(button("Terminal commands"));
  await user.click(await screen.findByRole("menuitem", { name: /Build/ }));
  await waitFor(() => expect(b.waiting()).toContain("terminals.list"));
  await act(async () => {
    for (const method of b.waiting())
      if (method === "terminals.list") b.replyTo(method, result({ terminals: [] }));
  });
  await waitFor(() =>
    expect(b.requests.find((r) => r.method === "terminals.create")?.params).toEqual({
      target: { session: raw },
      command,
      cols: 80,
      rows: 24,
    }),
  );
  expect(a.waiting()).not.toContain("terminals.create");
});
test("the same command on two computers has separate shortcuts", async () => {
  const command = { name: "Build", line: "make" };
  const { user, a, b } = await desktopApp(["folder-commands"], [command], true);
  act(() =>
    writeSavedSetting("keyboard.shortcuts", {
      [folderCommandId("local", command.name)]: "Alt+J",
      [folderCommandId(forgeId, command.name)]: "Ctrl+Shift+U",
    }),
  );
  await user.click(row("local/" + raw)!);
  await user.keyboard("{Control>}{Shift>}u{/Shift}{/Control}");
  expect(getLayout().state.bottom).toBe(false);
  await user.click(row(key)!);
  await user.keyboard("{Alt>}j{/Alt}");
  expect(getLayout().state.bottom).toBe(false);
  expect(b.waiting()).not.toContain("terminals.create");
  await user.keyboard("{Control>}{Shift>}u{/Shift}{/Control}");
  await waitFor(() => expect(b.waiting()).toContain("terminals.list"));
  await act(async () => {
    for (const method of b.waiting())
      if (method === "terminals.list") b.replyTo(method, result({ terminals: [] }));
  });
  await waitFor(() =>
    expect(b.requests.find((r) => r.method === "terminals.create")?.params).toMatchObject({
      target: { session: raw },
      command,
    }),
  );
  expect(a.waiting()).not.toContain("terminals.create");
});

test("disconnecting keeps the shortcut but prevents a command launch", async () => {
  const { user, b, local, remote, machines } = await desktopApp(
    ["folder-commands"],
    [{ name: "Test", line: "make test" }],
  );
  const choices = { [folderCommandId(forgeId, "Test")]: "Ctrl+Shift+U" };
  await user.click(row(key)!);
  const lost = sshState(forgeId, { state: "unavailable", connectedBefore: true, message: "lost" });
  act(() => {
    writeSavedSetting("keyboard.shortcuts", choices);
    b.setState(lost);
    machines.set([local, { ...remote, state: lost }]);
  });
  await screen.findByText("Waiting for connection");
  await user.keyboard("{Control>}{Shift>}u{/Shift}{/Control}");
  expect(getLayout().state.bottom).toBe(false);
  expect(b.waiting()).not.toContain("terminals.create");
  expect(readSavedSetting("keyboard.shortcuts")).toEqual(choices);
});

test("an older computer offers no folder commands", async () => {
  const { user, b } = await desktopApp([], [{ name: "Build", line: "make" }]);
  act(() =>
    writeSavedSetting("keyboard.shortcuts", {
      [folderCommandId(forgeId, "Build")]: "Ctrl+Shift+U",
    }),
  );
  await user.click(row(key)!);
  await user.keyboard("{Control>}{Shift>}u{/Shift}{/Control}");
  expect(getLayout().state.bottom).toBe(false);
  expect(b.waiting()).not.toContain("terminals.create");
  expect(screen.queryByRole("button", { name: "Terminal commands" })).toBeNull();
  await search(user, ">Build");
  expect(screen.queryByRole("option", { name: "Build" })).toBeNull();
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
      "timeline.subscribe",
      result({
        epoch: "e",
        seq: 1,
        reset: true,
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
  await waitFor(() =>
    expect(pages.open).toHaveBeenCalledWith(
      expect.objectContaining({ machine: forgeId, session: raw, page: "page" }),
    ),
  );
});

describe("leaving a machine", () => {
  const flush = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));

  const project = { kind: "project", id: "p1", seq: 2, data: { name: "One", path: "/code/one" } };
  const lastActivity = Date.now();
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
        lastActivity,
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

  describe("the source moving to another machine", () => {
    test("starts over on the machine's state, closes the open conversation, and opens it again only once when the machine is chosen again", async () => {
      const { fake, machines, source } = await renderDesktop({ sessions: ["s1", "s2"] });
      expect(rows()).toEqual(["s1", "s2"]);
      act(() => showView({ kind: "session", id: "s2" }));
      expect(currentView(getHistory())).toEqual({ kind: "session", id: "s2" });
      act(() => fake.setState(hostKeyChanged));
      expect(rows()).toEqual([]);
      expect(source.getState()).toBeUndefined();
      expect(
        screen.getByRole("button", { name: /^Connections: The host key changed$/ }),
      ).toBeTruthy();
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

    test("keeps what was typed in a machine's sessions, until that machine has their project no more", async () => {
      const harness = await renderDesktop({ sessions: ["s1", "s2"] });
      draftFor("s1", "local").belongsTo("p1");
      draftFor("s2", "local").belongsTo("p1");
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
      expect([getDraft("s2"), getCommitDraft("s2")]).toEqual(["another", ""]);
      act(() => fake.setState(connectedState(4)));
      await act(async () => {
        fake.subscribed(4, {
          epoch: "e3",
          seq: 1,
          reset: true,
          entities: [machineEntity("this", 1)] as Entity[],
        });
      });
      await flush();
      expect([getDraft("s1"), getDraft("s2")]).toEqual(["", ""]);
    });

    test("gives up a start whose message is sent, and keeps its text", async () => {
      const { fake, source } = await renderDesktop();
      remember({ draft: "Hello" });
      let start!: ReturnType<typeof startNewSession>;
      act(() => {
        start = startNewSession(
          source,
          {
            project: "p1",
            agent: "fake",
            text: "Hello",
            mode: null,
            model: null,
            thinkingLevel: null,
          },
          keepTried,
        );
      });
      await act(async () => fake.replyTo("sessions.start", result({ session: sessionOf("s9") })));
      await act(async () => fake.replyTo("sessions.send", result({})));
      expect(getMemory()).toMatchObject({ starting: true });
      act(() => fake.setState(hostKeyChanged));
      await act(() => start);
      expect(getMemory()).toMatchObject({ starting: false, draft: "Hello" });
    });
  });

  test("disconnecting a saved connection cancels uploads and keeps the text, and deleting it drops the drafts", async () => {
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
    expect(draftFor("a", forgeId).read()).toMatchObject({
      text: "private",
      chips: [{ state: "failed", file: { name: "note" } }],
    });
    draftFor("a", forgeId).update({ text: "other" });
    act(() => machines.set([localSummary()]));
    expect(controller.signal.aborted).toBe(true);
    expect(draftFor("a", forgeId).occupied).toBe(false);
    expect(draftFor("", forgeId).occupied).toBe(false);
    expect(getDraft("a")).toBe("local");
  });
});

test("a kept message goes only to its own computer when sent", async () => {
  const { user, a, b } = await desktopApp();
  await user.click(row(key)!);
  const field = screen.getByPlaceholderText<HTMLTextAreaElement>(/^Message /u);
  fireEvent.change(field, { target: { value: "Check the branch" } });
  await user.click(button("Add to the message"));
  await user.click(await screen.findByRole("menuitem", { name: "Keep for later" }));
  expect(field.value).toBe("");
  expect(b.waiting()).not.toContain("sessions.send");
  await user.click(button("Add to the message"));
  await user.click(await screen.findByRole("menuitem", { name: "Kept messages (1)" }));
  await user.click(await screen.findByRole("button", { name: /^Check the branch/u }));
  fireEvent.keyDown(field, { key: "Enter" });
  await waitFor(() =>
    expect(b.requests.find((r) => r.method === "sessions.send")?.params).toMatchObject({
      session: raw,
      text: "Check the branch",
    }),
  );
  expect(a.waiting()).not.toContain("sessions.send");
  await act(async () => b.replyTo("sessions.send", result({})));
});

test("the desktop shortcut starts dictation on the connected computer of the session", async () => {
  writeSavedSetting("dictation.computer", build);
  const workspace = createWorkspace({});
  const { user } = renderApp({ workspace });
  await machinesConnected(workspace.source, 2);
  await user.click(row(build + "/s05")!);
  const begin = vi.spyOn(workspace.tools.get(build)!.dictation, "begin");
  const here = vi.spyOn(workspace.tools.get("local")!.dictation, "begin");
  await user.click(button("Settings"));
  await user.click(
    within(await screen.findByRole("navigation", { name: "Settings pages" })).getByRole("button", {
      name: "Keyboard shortcuts",
    }),
  );
  await user.click(button("Change shortcut for Dictate"));
  await user.keyboard("{Control>}j{/Control}");
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await user.keyboard("{Control>}j{/Control}");
  await waitFor(() => expect(begin).toHaveBeenCalledOnce());
  expect(here).not.toHaveBeenCalled();
  await user.click(button("Stop dictation"));
});

test("a remote session keeps automatic staging and the commit and push checks", async () => {
  const { workspace, b } = await desktopApp([
    "git-push-checkout",
    "git-push-expected",
    "git-commit-checkout",
  ]);
  const { git } = workspace.tools.get(forgeId)!;
  const checkout = { root: "/work", branch: "topic", head: "a".repeat(40) };
  void git.commit(key, "Save", true, checkout);
  expect(b.requests.find((r) => r.method === "git.commit")?.params).toEqual({
    target: { session: raw },
    message: "Save",
    all: true,
    checkout,
  });
  void git.push(key, undefined, undefined, checkout);
  void git.push(key, undefined, checkout);
  expect(b.requests.filter((r) => r.method === "git.push").map((r) => r.params)).toEqual([
    { target: { session: raw }, checkout },
    { target: { session: raw }, expected: checkout },
  ]);
});
