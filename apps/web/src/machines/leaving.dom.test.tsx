import { act, screen } from "@testing-library/react";
import { beforeEach, describe, expect, test } from "vite-plus/test";
import type { Entity } from "@whaleshark/protocol";
import { draftFor, getDraft, resetDrafts, setDraft } from "../composer/drafts";
import type { Desktop } from "../desktop/desktop";
import type { ServerState } from "../desktop/server";
import { getCommitDraft, resetCommitDrafts, setCommitDraft } from "../git/drafts";
import { currentView, getHistory, showView } from "../history/history";
import { getMemory, remember, resetNewSession } from "../new-session/memory";
import { startNewSession } from "../new-session/start";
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
  test("the source starts over on the machine's state", async () => {
    const { fake, machines, source } = await renderDesktop({ sessions: ["s1", "s2"] });
    expect(rows()).toEqual(["s1", "s2"]);
    act(() => fake.setState(hostKeyChanged));
    expect(rows()).toEqual([]);
    expect(source.getState()).toBeUndefined();
    expect(screen.getByRole("button", { name: /^Connections: Host key changed$/ })).toBeTruthy();
    act(() => machines.set([localSummary(), sshSummary(forgeId, "Forge", hostKeyChanged)]));
  });

  test("closes the open conversation, and opens it again when the machine is chosen again", async () => {
    const { fake, machines } = await renderDesktop({ sessions: ["s1", "s2"] });
    act(() => showView({ kind: "session", id: "s2" }));
    expect(currentView(getHistory())).toEqual({ kind: "session", id: "s2" });
    act(() => fake.setState(hostKeyChanged));
    expect(currentView(getHistory())).toEqual({ kind: "new" });

    act(() => machines.set([localSummary(), sshSummary(forgeId, "Forge", hostKeyChanged)]));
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
