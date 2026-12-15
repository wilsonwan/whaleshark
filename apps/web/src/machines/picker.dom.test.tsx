import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test } from "vite-plus/test";
import type { Entity } from "@whaleshark/protocol";
import { commands } from "../commands/registry";
import { draftFor, getDraft, resetDrafts, setDraft } from "../composer/drafts";
import type { Desktop } from "../desktop/desktop";
import type { MachineState, ServerState } from "../desktop/server";
import { getCommitDraft, resetCommitDrafts, setCommitDraft } from "../git/drafts";
import { currentView, getHistory, showView } from "../history/history";
import { getLayout, toggleSidebar } from "../layout/layout";
import { getMemory, remember, resetNewSession } from "../new-session/memory";
import { startNewSession } from "../new-session/start";
import { createMockSource } from "../sessions/mock";
import { createServerSource } from "../sessions/server-source";
import { resetOverlays } from "../shell/overlays";
import { renderApp } from "../test/app";
import {
  anvilId,
  connectedState,
  fakeMachines,
  forgeId,
  localSummary,
  sshState,
  sshSummary,
} from "../test/machines";
import { fakeServer, machine as machineEntity, result } from "../test/server";
import { setPickerOpen } from "./picker";
import type { MachineSummary } from "./interface";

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
  setPickerOpen(false);
});

afterEach(() => {
  setPickerOpen(false);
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

const pickerButton = (name: string | RegExp) => screen.getByRole("button", { name });

async function openMenu(user: ReturnType<typeof renderApp>["user"]) {
  await user.click(pickerButton(/^Connection: /));
  return within(await screen.findByRole("menu"));
}

describe("the machine picker", () => {
  test("shows the chosen machine's name, and its state in words in its accessible name", async () => {
    await renderDesktop();
    const button = pickerButton("Connection: This computer, Connected");
    expect(button.textContent).toBe("This computer");
    expect(button.getAttribute("aria-haspopup")).toBe("menu");
  });

  test("lists this computer and every connection in order, each with its state in words", async () => {
    const { user } = await renderDesktop();
    const menu = await openMenu(user);
    expect(
      menu
        .getAllByRole("menuitem")
        .map((item) => item.getAttribute("aria-label") ?? item.textContent),
    ).toEqual([
      "Connection: This computer, Connected",
      "Connection: Forge, Needs you",
      "Connection: Anvil, Not connected",
      "Add a connection…",
      "Manage connections…",
    ]);
    expect(
      menu
        .getByRole("menuitem", { name: /^Connection: This computer/ })
        .getAttribute("aria-current"),
    ).toBe("true");
    expect(
      menu.getByRole("menuitem", { name: /^Connection: Forge/ }).getAttribute("aria-current"),
    ).toBeNull();
    expect(menu.getByRole("menuitem", { name: /^Connection: Forge/ }).textContent).toContain(
      "Needs you",
    );
  });

  test("names each state in words, and keeps them apart from this computer's", async () => {
    const states: Array<[MachineState, string]> = [
      [sshState("a00000000001", { state: "connecting" }), "Connecting"],
      [
        sshState("a00000000002", { state: "needs-person", reason: "auth", message: "m" }),
        "Needs you",
      ],
      [
        sshState("a00000000003", {
          state: "needs-person",
          reason: "host-key-unknown",
          message: "m",
        }),
        "Needs you",
      ],
      [
        sshState("a00000000004", { state: "not-installed", reason: "missing" }),
        "Server not installed",
      ],
      [
        sshState("a00000000005", { state: "not-installed", reason: "old" }),
        "Server needs an update",
      ],
      [
        sshState("a00000000006", { state: "unavailable", message: "m", connectedBefore: false }),
        "Cannot reach the server",
      ],
      [
        sshState("a00000000007", { state: "unavailable", message: "m", connectedBefore: true }),
        "Reconnecting",
      ],
      [
        sshState("a00000000008", { state: "not-running", connectedBefore: false }),
        "Server not running",
      ],
    ];
    const { user } = await renderDesktop({
      list: [
        localSummary(),
        ...states.map(([state], index) => sshSummary(state.machine, `Box ${index}`, state)),
      ],
    });
    const menu = await openMenu(user);
    expect(
      menu
        .getAllByRole("menuitem")
        .slice(1, 1 + states.length)
        .map((item) => item.getAttribute("aria-label")),
    ).toEqual(states.map(([, words], index) => `Connection: Box ${index}, ${words}`));
  });

  test("has no picker with sample data", () => {
    renderApp({ source: createMockSource({ projects: [], sessions: [] }) });
    expect(screen.queryByRole("button", { name: /^Connection: / })).toBeNull();
  });

  test("has no picker in a desktop with no machines part", async () => {
    const fake = fakeServer(connectedState(1));
    renderApp({ source: createServerSource(fake.server), desktop: { server: fake.server } });
    await flush();
    expect(screen.queryByRole("button", { name: /^Connection: / })).toBeNull();
  });

  test("has no picker when the machines part comes with no server part", async () => {
    const machines = fakeMachines([localSummary()]);
    const { user } = renderApp({ desktop: { machines: machines.part } });
    await flush();
    expect(screen.queryByRole("button", { name: /^Connection: / })).toBeNull();
    await user.keyboard("{Control>}k{/Control}");
    const palette = await screen.findByRole("dialog", { name: "Command palette" });
    await user.keyboard("switch connection");
    expect(within(palette).queryByRole("option", { name: /Switch connection…/ })).toBeNull();
  });

  test("follows a change of state in the list", async () => {
    const { machines } = await renderDesktop();
    act(() =>
      machines.set([
        localSummary(sshState("local", { state: "connecting" })),
        sshSummary(forgeId, "Forge"),
      ]),
    );
    expect(pickerButton("Connection: This computer, Connecting")).toBeTruthy();
  });

  test("Manage connections opens the Connections page", async () => {
    const { user } = await renderDesktop();
    const menu = await openMenu(user);
    await user.click(menu.getByRole("menuitem", { name: "Manage connections…" }));
    expect(await screen.findByRole("dialog", { name: "Connections" })).toBeTruthy();
  });

  test("Add a connection opens the Connections page with the connection dialog", async () => {
    const { user } = await renderDesktop();
    const menu = await openMenu(user);
    await user.click(menu.getByRole("menuitem", { name: "Add a connection…" }));
    expect(await screen.findByRole("dialog", { name: "Add a connection" })).toBeTruthy();
  });
});

type Harness = Awaited<ReturnType<typeof renderDesktop>>;

async function leaveAndReturn(
  { user, fake, machines }: Harness,
  back: { connection: number; sessions: string[]; meanwhile?: () => void },
) {
  let menu = await openMenu(user);
  await user.click(menu.getByRole("menuitem", { name: /^Connection: Forge/ }));
  act(() => fake.setState(hostKeyChanged));
  act(() => machines.set([localSummary(), sshSummary(forgeId, "Forge", hostKeyChanged)]));
  menu = await openMenu(user);
  await user.click(menu.getByRole("menuitem", { name: /^Connection: This computer/ }));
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

describe("choosing a machine", () => {
  test("asks the main process, and the source starts over on the machine's state", async () => {
    const { user, fake, machines, source } = await renderDesktop({ sessions: ["s1", "s2"] });
    expect(rows()).toEqual(["s1", "s2"]);
    const menu = await openMenu(user);
    await user.click(menu.getByRole("menuitem", { name: /^Connection: Forge/ }));
    expect(machines.mocks.choose).toHaveBeenCalledExactlyOnceWith(forgeId);
    act(() => fake.setState(hostKeyChanged));
    expect(rows()).toEqual([]);
    expect(source.getState()).toBeUndefined();
    const notice = within(screen.getByRole("region", { name: "Connection" }));
    expect(notice.getByText("The host key of Forge has changed.")).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Connections: Host key changed$/ })).toBeTruthy();
    act(() => machines.set([localSummary(), sshSummary(forgeId, "Forge", hostKeyChanged)]));
    expect(pickerButton("Connection: Forge, Needs you").textContent).toBe("Forge");
  });

  test("closes the open conversation, and opens it again when the machine is chosen again", async () => {
    const { user, fake, machines } = await renderDesktop({ sessions: ["s1", "s2"] });
    act(() => showView({ kind: "session", id: "s2" }));
    expect(currentView(getHistory())).toEqual({ kind: "session", id: "s2" });
    let menu = await openMenu(user);
    await user.click(menu.getByRole("menuitem", { name: /^Connection: Forge/ }));
    act(() => fake.setState(hostKeyChanged));
    expect(currentView(getHistory())).toEqual({ kind: "new" });

    act(() => machines.set([localSummary(), sshSummary(forgeId, "Forge", hostKeyChanged)]));
    menu = await openMenu(user);
    await user.click(menu.getByRole("menuitem", { name: /^Connection: This computer/ }));
    expect(machines.mocks.choose).toHaveBeenLastCalledWith("local");
    act(() => fake.setState(connectedState(2)));
    expect(currentView(getHistory())).toEqual({ kind: "new" });
    await act(async () => {
      fake.subscribed(2, {
        epoch: "e2",
        seq: 1,
        reset: true,
        entities: [machineEntity("this", 1), project, sessionOf("s1"), sessionOf("s2")] as Entity[],
      });
    });
    await flush();
    expect(currentView(getHistory())).toEqual({ kind: "session", id: "s2" });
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

  test("opens a remembered conversation only once", async () => {
    const harness = await renderDesktop({ sessions: ["s1", "s2"] });
    act(() => showView({ kind: "session", id: "s2" }));
    await leaveAndReturn(harness, { connection: 2, sessions: ["s1", "s2"] });
    expect(currentView(getHistory())).toEqual({ kind: "session", id: "s2" });
    act(() => showView({ kind: "new" }));
    act(() => harness.fake.setState(connectedState(3)));
    await act(async () => {
      harness.fake.subscribed(3, {
        epoch: "e2",
        seq: 2,
        reset: false,
        entities: [],
      });
    });
    await flush();
    expect(currentView(getHistory())).toEqual({ kind: "new" });
  });

  test("opens nothing on a machine other than the one whose conversation it remembered", async () => {
    const { user, fake, machines } = await renderDesktop({ sessions: ["s1"] });
    const forgeConnected = sshState(forgeId, {
      state: "connected",
      connection: 1,
      server: { name: "whaleshark-server", version: "0.0.0" },
      protocol: 1,
      features: [],
    });
    const forgeList = [localSummary(), sshSummary(forgeId, "Forge", forgeConnected)];
    act(() => machines.set(forgeList));
    let menu = await openMenu(user);
    await user.click(menu.getByRole("menuitem", { name: /^Connection: Forge/ }));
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
    menu = await openMenu(user);
    await user.click(menu.getByRole("menuitem", { name: /^Connection: This computer/ }));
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
    menu = await openMenu(user);
    await user.click(menu.getByRole("menuitem", { name: /^Connection: Forge/ }));
    await act(async () => {
      fake.changed(2, "e2", 1, 2, [machineEntity("renamed", 2)]);
    });
    await flush();
    expect(currentView(getHistory())).toEqual({ kind: "new" });
  });

  test("choosing the machine already chosen asks the main process, which connects it if it is off", async () => {
    const { user, machines } = await renderDesktop();
    const menu = await openMenu(user);
    await user.click(menu.getByRole("menuitem", { name: /^Connection: This computer/ }));
    expect(machines.mocks.choose).toHaveBeenCalledExactlyOnceWith("local");
  });
});

describe("Ctrl+Shift+M and the palette", () => {
  test("Ctrl+Shift+M opens the picker, and Escape closes it", async () => {
    const { user } = await renderDesktop();
    expect(screen.queryByRole("menu")).toBeNull();
    await user.keyboard("{Control>}{Shift>}m{/Shift}{/Control}");
    const menu = await screen.findByRole("menu");
    expect(within(menu).getAllByRole("menuitem")).toHaveLength(5);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    await waitFor(() =>
      expect(document.activeElement).toBe(pickerButton("Connection: This computer, Connected")),
    );
  });

  test("Ctrl+Shift+M shows the sidebar when it is hidden", async () => {
    const { user } = await renderDesktop();
    act(() => toggleSidebar());
    expect(getLayout().state.sidebar).toBe(false);
    await user.keyboard("{Control>}{Shift>}m{/Shift}{/Control}");
    expect(getLayout().state.sidebar).toBe(true);
    expect(await screen.findByRole("menu")).toBeTruthy();
  });

  test("the palette lists Switch connection… with its shortcut, and running it opens the picker", async () => {
    const { user } = await renderDesktop();
    await user.keyboard("{Control>}k{/Control}");
    const palette = await screen.findByRole("dialog", { name: "Command palette" });
    await waitFor(() => expect(document.activeElement).toBe(within(palette).getByRole("combobox")));
    await user.keyboard("switch connection");
    const entry = within(palette).getByRole("option", { name: /Switch connection…/ });
    expect(entry.textContent).toContain("Ctrl+Shift+M");
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("menu")).toBeTruthy();
  });

  test("neither is there with sample data, or before the machines are listed", async () => {
    const { user } = renderApp({ source: createMockSource({ projects: [], sessions: [] }) });
    await user.keyboard("{Control>}{Shift>}m{/Shift}{/Control}");
    expect(screen.queryByRole("menu")).toBeNull();
    await user.keyboard("{Control>}k{/Control}");
    const palette = await screen.findByRole("dialog", { name: "Command palette" });
    await user.keyboard("switch connection");
    expect(within(palette).queryByRole("option", { name: /Switch connection…/ })).toBeNull();
    expect(commands.some((command) => command.title === "Switch connection…")).toBe(true);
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
