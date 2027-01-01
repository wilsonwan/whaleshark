import { prepareMove } from "./prepare";
import { commentsOf } from "../changes";
import { draftSummary, followDraft } from "./draft";
import { connectedState } from "../test/server";
import { idOf } from "../test/hub";
import { forgeId, anvilId } from "../test/machines";
import { deferred } from "../test/agents";
import { moveSourceRefusals, moveDestinationRefusals, type Params } from "@whaleshark/protocol";
import { project, session } from "../test/sessions";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vite-plus/test";
import { draftFor, fullText, uploaded } from "../composer";
import {
  createMockSource,
  sampleAgents,
  createWorkspace,
  currentView,
  getHistory,
  renderApp,
  showView,
} from "../test/app";
import { machinesConnected } from "../test/connections";
import { useFastClock } from "../test/fast-clock";
import { appFailures, failed, ok, type SourceMachine } from "../sessions";
import { getOverlays } from "../shell";

const id = "local/s16";
const button = (name: string) => screen.getByRole("button", { name });
beforeEach(useFastClock);
async function setup() {
  const workspace = createWorkspace({});
  const { user, unmount } = renderApp({ workspace, width: 480 });
  const { source } = workspace;
  await machinesConnected(source, 2);
  await act(async () => showView({ kind: "session", id }));
  const remote = source.forMachine!("000000000001");
  const start = vi.spyOn(source.forMachine!("local"), "startMove");
  const expectMove = remote.expectMove;
  const invite = vi.spyOn(remote, "expectMove");
  async function dialog() {
    await user.click(button("Session menu"));
    await user.click(await screen.findByRole("menuitem", { name: "Move to another computer…" }));
    const dialog = await screen.findByRole("dialog", { name: "Move to another computer" });
    await waitFor(() => expect(dialog.textContent).not.toContain("Checking"));
    return within(dialog);
  }
  return { user, unmount, source, remote, invite, expectMove, start, dialog, workspace };
}
function acceptMove({ wanted }: Params<"sessions.expectMove">) {
  return Promise.resolve(
    ok({ state: "ready" as const, ticket: "accepted", expires: Date.now() + 5000, chosen: wanted }),
  );
}

test("history stays on the session until Move to another computer closes", async () => {
  const { user, dialog } = await setup();
  act(() => showView({ kind: "new" }));
  await user.keyboard("{Alt>}{ArrowLeft}{/Alt}");
  await dialog();
  for (const button of [3, 4]) {
    expect(fireEvent.mouseDown(document.body, { button })).toBe(false);
    expect(fireEvent.mouseUp(document.body, { button })).toBe(false);
    expect(currentView(getHistory())).toMatchObject({ id });
  }
  for (const key of ["ArrowLeft", "ArrowRight"]) {
    await user.keyboard(`{Alt>}{${key}}{/Alt}`);
    expect(currentView(getHistory())).toMatchObject({ id });
  }
  await user.click(button("Cancel"));
  expect(document.activeElement === button("Session menu")).toBe(true);
});

test("the destination shows its defaults before moving a session with a specific model", async () => {
  const { source, invite, expectMove, start, dialog, user } = await setup();
  await act(async () => {
    await source.setModel(id, "sample-large", "high");
  });
  invite.mockImplementation(({ wanted, ...offer }) =>
    expectMove({ ...offer, wanted: { ...wanted, model: null, thinkingLevel: null } }),
  );
  const panel = await dialog();
  expect(invite).toHaveBeenCalledWith(
    expect.objectContaining({
      wanted: expect.objectContaining({ model: "sample-large", thinkingLevel: "high" }),
    }),
  );
  expect(panel.getByText(/Default model · Default thinking/)).toBeTruthy();
  expect(start).not.toHaveBeenCalled();
  await user.click(button("Move"));
  expect(invite).toHaveBeenCalledOnce();
  expect(start).toHaveBeenCalledOnce();
});

test("an expired invitation waits for the new thinking level before moving", async () => {
  const { source, invite, remote, start, dialog, user } = await setup();
  await act(async () => {
    await source.setModel(id, "sample-large", "high");
  });
  const next = deferred<Awaited<ReturnType<typeof remote.expectMove>>>();
  invite
    .mockImplementationOnce(async ({ wanted }) =>
      ok({
        state: "ready",
        ticket: "first",
        expires: Date.now() + 5000,
        chosen: { ...wanted, thinkingLevel: null },
      }),
    )
    .mockReturnValueOnce(next.promise);
  const panel = await dialog();
  expect(panel.getByText("sample-large · Default thinking")).toBeTruthy();
  await act(async () => vi.advanceTimersByTime(5000));
  expect(button("Move").hasAttribute("disabled")).toBe(true);
  expect(panel.queryByText(/Default thinking/)).toBeNull();
  await act(async () =>
    next.resolve(
      ok({
        state: "ready",
        ticket: "second",
        expires: Date.now() + 5000,
        chosen: invite.mock.calls[1]![0].wanted,
      }),
    ),
  );
  expect(panel.getByText("sample-large · high")).toBeTruthy();
  expect(start).not.toHaveBeenCalled();
  await user.click(button("Move"));
  expect(start).toHaveBeenCalledWith(expect.objectContaining({ ticket: "second" }));
});

test("a late reply cannot replace the invitation after changing the code choice", async () => {
  const { invite, remote, start, dialog, user } = await setup();
  const pending = deferred<Awaited<ReturnType<typeof remote.expectMove>>>();
  invite
    .mockImplementationOnce(acceptMove)
    .mockReturnValueOnce(pending.promise)
    .mockImplementationOnce(acceptMove);
  const panel = await dialog();
  const code = panel.getByRole("checkbox", { name: "Include my code" });
  await user.click(code);
  expect(button("Move").hasAttribute("disabled")).toBe(true);
  await user.click(code);
  await act(async () => pending.resolve(failed("Old reply")));
  expect(panel.queryByText("Old reply")).toBeNull();
  await user.click(button("Move"));
  expect(start).toHaveBeenCalledWith(expect.objectContaining({ ticket: "accepted", code: true }));
});

test("the receiving computer invites the original session and the draft follows it once", async () => {
  const { user, source, dialog, invite, start } = await setup();
  const from = draftFor(id, "local");
  act(() => from.update({ text: "Follow up tomorrow" }));
  const panel = await dialog();
  expect(panel.getByText(/3 commits not pushed, 5 changed files/)).toBeTruthy();
  expect(panel.getByText(/Draft text follows on this device/)).toBeTruthy();
  expect(panel.getByText("34 MB")).toBeTruthy();
  expect(panel.getByText("Not connected")).toBeTruthy();
  expect(panel.queryByRole("combobox")).toBeNull();
  await user.click(button("Move"));
  expect(invite).toHaveBeenCalledWith(
    expect.objectContaining({
      session: "s16",
      project: "000000000001/api-gateway",
      bytes: 2000000,
      code: true,
    }),
  );
  expect(start).toHaveBeenCalledWith(
    expect.objectContaining({ session: id, ticket: expect.any(String) }),
  );
  expect(await screen.findByText(/Packing ·/)).toBeTruthy();
  expect(from.read().text).toBe("Follow up tomorrow");
  expect(screen.queryByRole("textbox", { name: "Message" })).toBeNull();
  await act(async () => vi.advanceTimersByTime(1750));
  expect(screen.getByText(/Sending 17 MB of 34 MB/)).toBeTruthy();
  await act(async () => vi.advanceTimersByTime(2400));
  expect(screen.getByText(/Unpacking ·/)).toBeTruthy();
  await act(async () => vi.advanceTimersByTime(950));
  const rows = source.getState()!.sessions;
  const old = rows.find((row) => row.id === id)!;
  expect(old.archivedAt).not.toBeNull();
  const next = rows.find((row) => row.title === old.title && row.archivedAt === null)!;
  expect(currentView(getHistory())).toMatchObject({ id: next.id });
  expect(draftFor(next.id, next.machine).read().text).toBe("Follow up tomorrow");
  expect(from.read().text).toBe("");
  await user.click(
    within(screen.getByRole("main")).getByRole("button", { name: "Moved from workstation" }),
  );
  expect(currentView(getHistory())).toMatchObject({ id });
  expect(screen.queryByRole("textbox", { name: "Message" })).toBeNull();
  await user.click(
    within(screen.getByRole("main")).getByRole("button", { name: "Moved to build-linux" }),
  );
  expect(currentView(getHistory())).toMatchObject({ id: next.id });
});
test("a refusal keeps the session here, retry can omit code, and Stop restores the draft", async () => {
  const { user, dialog, invite, start } = await setup();
  invite.mockResolvedValueOnce(
    ok({ state: "refused", reason: "space", message: "Not enough space." }),
  );
  await dialog();
  expect(button("Move").hasAttribute("disabled")).toBe(true);
  expect(start).not.toHaveBeenCalled();
  expect(screen.getByText("Not enough space.")).toBeTruthy();
  await user.click(button("Try again"));
  await user.click(await screen.findByRole("checkbox", { name: "Include my code" }));
  await user.click(button("Move"));
  expect(invite).toHaveBeenLastCalledWith(expect.objectContaining({ bytes: 2000000, code: false }));
  await user.click(await screen.findByRole("button", { name: "Stop" }));
  await waitFor(() =>
    expect(screen.getByText(/Move stopped. The session is still here/)).toBeTruthy(),
  );
});

test("the dialog keeps keyboard focus after the menu closes", async () => {
  const { dialog, user } = await setup();
  await dialog();
  await act(async () => vi.advanceTimersByTime(350));
  expect(document.activeElement?.closest('[role="dialog"]')).toBeTruthy();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(document.activeElement).toBe(button("Session menu")));
});
test("moving while reading another session carries the draft without opening the destination", async () => {
  const { source, user, dialog } = await setup();
  const draft = draftFor(id, "local");
  act(() => draft.update({ text: "Save this" }));
  await dialog();
  await user.click(button("Move"));
  await act(async () => showView({ kind: "session", id: "local/s13" }));
  await act(async () => vi.advanceTimersByTime(5100));
  const move = source.getState()!.sessions.find((row) => row.id === id)?.move;
  expect(currentView(getHistory())).toMatchObject({ id: "local/s13" });
  if (move?.step !== "done") throw Error("Move did not finish");
  expect(draftFor("000000000001/" + move.session, "000000000001").read().text).toBe("Save this");
});
test("a move that might have arrived needs an explicit choice before writing here", async () => {
  const row = session("old", {
    move: { step: "unknown", name: "Studio", computer: crypto.randomUUID() },
  });
  const source = createMockSource({ projects: [project("p1")], sessions: [row] });
  const { user } = renderApp({ source });
  await act(async () => showView({ kind: "session", id: row.id }));
  expect(screen.getByText(/two copies/)).toBeTruthy();
  expect(screen.queryByRole("textbox", { name: "Message" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
  await user.click(button("Use it here again"));
  expect(await screen.findByRole("textbox", { name: "Message" })).toBeTruthy();
});
test("a line with no code explains a disconnected destination", async () => {
  const source = createMockSource({
    projects: [project("p1")],
    sessions: [session("old")],
    timelines: {
      old: [
        {
          kind: "session-move",
          id: "line",
          time: 1,
          computer: crypto.randomUUID(),
          session: "after",
          direction: "to",
          name: "Studio",
          code: false,
        },
      ],
    },
  });
  const { user } = renderApp({ source });
  await act(async () => showView({ kind: "session", id: "old" }));
  expect(screen.getByText(/without code/)).toBeTruthy();
  await user.click(button("Moved to Studio"));
  expect(screen.getByText("Studio is not connected.")).toBeTruthy();
});
test("a move fits on an older destination with less space than the code estimate", async () => {
  const { user, invite, dialog, start, expectMove } = await setup();
  invite.mockImplementation(async (offer) =>
    offer.bytes > 20000000
      ? ok({ state: "refused", reason: "space", message: "Not enough space." })
      : expectMove(offer),
  );
  await dialog();
  await user.click(button("Move"));
  expect(start).toHaveBeenCalledWith(expect.objectContaining({ code: true }));
});

test("a high code estimate still allows a move, and ignored paths never appear", async () => {
  const { user, source, dialog, invite } = await setup();
  const preview = await source.inspectMove(id);
  if (!preview.ok || preview.value.state !== "ready" || !preview.value.repository)
    throw Error("Inspection failed");
  vi.spyOn(source.forMachine!("local"), "inspectMove").mockResolvedValue(
    ok({
      ...preview.value,
      repository: { ...preview.value.repository, bytes: 1200000000, ignored: null },
    }),
  );
  const panel = await dialog();
  expect(panel.getByText(/1.20 GB/)).toBeTruthy();
  expect(panel.getByText(/ignored files/)).toBeTruthy();
  await user.click(button("Move"));
  expect(invite).toHaveBeenCalledWith(expect.objectContaining({ bytes: 2000000, code: true }));
});
test.each([
  ["codex", false, true],
  ["claudecode", true, false],
  ["claudecode", false, true],
] as const)(
  "uses the current Fast setting for %s after starting at %s",
  async (agent, before, after) => {
    const { source, remote, dialog, user, invite, start } = await setup();
    const local = source.forMachine!("local");
    const state = local.getState()!;
    const show = (fast: boolean) => ({
      ...state,
      sessions: state.sessions.map((s) =>
        s.id === id ? { ...s, agent, fast, ultracode: true, model: "large" } : s,
      ),
    });
    const read = vi.spyOn(local, "getState").mockReturnValue(show(before));
    vi.spyOn(remote, "listAgents").mockResolvedValue(ok([{ ...sampleAgents[0]!, id: agent }]));
    const preview = await source.inspectMove(id);
    if (!preview.ok || preview.value.state !== "ready") throw Error("Inspection failed");
    vi.spyOn(local, "inspectMove").mockResolvedValue(
      ok({ ...preview.value, fast: agent === "codex" || before }),
    );
    invite.mockImplementation(async ({ wanted }) =>
      ok({
        state: "ready",
        ticket: wanted.fast ? "fast" : "normal",
        expires: Date.now() + 5000,
        chosen: { ...wanted, ultracode: false },
      }),
    );
    const panel = await dialog();
    expect(panel.getByText("Ultracode will be off.")).toBeTruthy();
    if (agent === "claudecode") {
      read.mockReturnValue(show(after));
      await act(async () => {
        await source.setModel(id, "sample-large", null, true, after);
        vi.advanceTimersByTime(100);
      });
      expect(invite).toHaveBeenCalledTimes(2);
    }
    expect(invite.mock.calls.at(-1)?.[0].wanted.fast).toBe(after || undefined);
    await user.click(button("Move"));
    expect(start).toHaveBeenCalledWith(
      expect.objectContaining({ ticket: after ? "fast" : "normal" }),
    );
  },
);

test("an older source warns about unknown settings", async () => {
  const { source, dialog, start } = await setup();
  vi.spyOn(source.forMachine!("local"), "getConnection").mockReturnValue({
    source: "server",
    state: connectedState(1, undefined, ["session-move"]),
    machine: "Desk",
    live: true,
    tooOld: false,
  });
  const panel = await dialog();
  expect(start).not.toHaveBeenCalled();
  expect(panel.getByText(/Fast mode and Ultracode may turn off/)).toBeTruthy();
});

test("a destination that drops model settings needs confirmation", async () => {
  const { source, dialog, user, invite, start, expectMove } = await setup();
  await act(async () => {
    expect((await source.setModel(id, "sample-large", null, true, true)).ok).toBe(true);
  });
  invite.mockImplementation(({ wanted, ...params }) =>
    expectMove({ ...params, wanted: { ...wanted, fast: undefined, ultracode: undefined } }),
  );
  const panel = await dialog();
  expect(invite).toHaveBeenCalledWith(
    expect.objectContaining({
      wanted: expect.objectContaining({ fast: true, ultracode: true }),
    }),
  );
  expect(start).not.toHaveBeenCalled();
  expect(panel.getByText("Fast mode will be off.")).toBeTruthy();
  expect(panel.getByText("Ultracode will be off.")).toBeTruthy();
  await user.click(button("Move"));
  expect(start).toHaveBeenCalledOnce();
});

test("a child losing Fast mode needs confirmation even when the parent is unchanged", async () => {
  const { source, dialog, user, invite, start } = await setup();
  const preview = await source.inspectMove(id);
  if (!preview.ok || preview.value.state !== "ready") throw Error("Inspection failed");
  const children = [
    {
      id: "child",
      agent: "codex",
      mode: "ask" as const,
      model: "large",
      thinkingLevel: null,
      fast: true,
    },
  ];
  vi.spyOn(source.forMachine!("local"), "inspectMove").mockResolvedValue(
    ok({ ...preview.value, children }),
  );
  await dialog();
  expect(invite).toHaveBeenCalledWith(expect.objectContaining({ children }));
  expect(start).not.toHaveBeenCalled();
  expect(screen.getByText("Some child sessions will lose Fast mode.")).toBeTruthy();
  await user.click(button("Cancel"));
  expect(start).not.toHaveBeenCalled();
});

test("a missing agent requires choosing a ready one and drops the old model", async () => {
  const { remote, dialog, user, invite } = await setup();
  const replacement = { ...sampleAgents[0]!, id: "other", name: "Other agent" };
  vi.spyOn(remote, "listAgents").mockResolvedValue(ok([replacement, sampleAgents[2]!]));
  const panel = await dialog();
  expect(button("Move").hasAttribute("disabled")).toBe(true);
  await user.click(await panel.findByRole("combobox", { name: "Agent" }));
  await user.click(await screen.findByRole("option", { name: "Other agent" }));
  await user.click(button("Move"));
  expect(invite).toHaveBeenCalledWith(
    expect.objectContaining({
      wanted: expect.objectContaining({ agent: "other", model: null, thinkingLevel: null }),
    }),
  );
});
test.each(moveSourceRefusals)(
  "the source explains %s before requesting a ticket",
  async (reason) => {
    const { dialog, source, invite } = await setup();
    vi.spyOn(source.forMachine!("local"), "inspectMove").mockResolvedValue(
      ok({ state: "refused", reason, message: "Cannot move because of " + reason }),
    );
    const panel = await dialog();
    expect(panel.getByRole("alert").textContent).toContain(reason);
    expect(button("Move").hasAttribute("disabled")).toBe(true);
    expect(invite).not.toHaveBeenCalled();
  },
);
test.each(moveDestinationRefusals)("a %s refusal never starts the move", async (reason) => {
  const { dialog, invite, start } = await setup();
  invite.mockResolvedValue(ok({ state: "refused", reason, message: "Check " + reason + "." }));
  await dialog();
  expect(button("Move").hasAttribute("disabled")).toBe(true);
  expect(screen.getByText("Check " + reason + ".")).toBeTruthy();
  expect(start).not.toHaveBeenCalled();
});

test("Link them opens Hub and does not invite the other computer", async () => {
  const { user, dialog, workspace, invite } = await setup();
  workspace.store.sample = false;
  const panel = await dialog();
  await user.click(panel.getByRole("button", { name: /Link them/ }));
  expect(getOverlays().settings).toBe("hub-computers");
  expect(invite).not.toHaveBeenCalled();
});
test("the missing folder action opens Add folder on the receiving computer", async () => {
  const { source, user, dialog } = await setup();
  const local = source.forMachine!("local");
  const state = local.getState()!;
  vi.spyOn(local, "getState").mockReturnValue({
    ...state,
    projects: state.projects.filter((p) => p.machine === "local"),
  });
  const panel = await dialog();
  await user.click(panel.getByRole("button", { name: /Add the folder there/ }));
  expect(getOverlays().addMachine).toBe("000000000001");
});
test("two clones require a choice of path even when only one has a shared key", async () => {
  const { source, user, dialog, invite } = await setup();
  invite.mockImplementation(acceptMove);
  const local = source.forMachine!("local");
  const state = local.getState()!;
  const folder = state.projects.find((p) => p.id === "000000000001/api-gateway")!;
  vi.spyOn(local, "getState").mockReturnValue({
    ...state,
    projects: [
      ...state.projects,
      {
        ...folder,
        id: "000000000001/another",
        name: "other",
        path: "/work/other",
        sharedKey: undefined,
      },
    ],
  });
  const panel = await dialog();
  expect(button("Move").hasAttribute("disabled")).toBe(true);
  await user.click(await panel.findByRole("combobox", { name: "Folder" }));
  await user.click(await screen.findByRole("option", { name: "/work/other" }));
  await user.click(button("Move"));
  expect(invite).toHaveBeenCalledWith(expect.objectContaining({ project: "000000000001/another" }));
});
test("a lost reply to Start is not proof that the session stayed here", async () => {
  const { start, user, dialog } = await setup();
  start.mockResolvedValueOnce(failed(appFailures.connection_lost));
  await dialog();
  await user.click(button("Move"));
  expect(start).toHaveBeenCalledOnce();
  expect(await screen.findByText(/check both computers/)).toBeTruthy();
  expect(screen.queryByText(/still here/)).toBeNull();
});

test("quotes and pasted words follow the draft while uploads stay with the original", async () => {
  const { source, user, dialog } = await setup();
  const old = draftFor(id, "local");
  const quote = { kind: "quote" as const, source: "You", text: "Check this" };
  const file = { id: "file", kind: "file" as const, name: "notes.txt", mediaType: null, size: 12 };
  act(() =>
    old.update({
      text: "/review Please read",
      command: "/review",
      excerpts: [quote],
      chips: uploaded([file, { ...file, id: "paste", pasted: "Pasted words" }]),
    }),
  );
  await dialog();
  await user.click(button("Move"));
  await act(async () => vi.advanceTimersByTime(5100));
  const move = source.getState()!.sessions.find((s) => s.id === id)?.move;
  if (move?.step !== "done") throw Error("Move did not finish");
  const draft = draftFor("000000000001/" + move.session, "000000000001").read();
  expect(fullText({ ...draft, files: [] })).toBe(
    "/review\n\n> Check this\n\nPlease read\nPasted words",
  );
  expect(draft.excerpts).toEqual([quote]);
  expect(draft.chips).toEqual([]);
  expect(old.read()).toMatchObject({ text: "", excerpts: [], chips: [{ file }] });
  expect(screen.getByText(/notes.txt stayed/)).toBeTruthy();
});
test("a local refusal can be closed or cleared by sending", async () => {
  const { user, dialog, start } = await setup();
  start.mockResolvedValue(failed("Busy."));
  await dialog();
  await user.click(button("Move"));
  await user.click(button("Dismiss move notice"));
  expect(screen.queryByText(/Busy. The session/)).toBeNull();
  await dialog();
  await user.click(button("Move"));
  await user.type(screen.getByRole("textbox", { name: "Message" }), "Hello{Enter}");
  expect(screen.queryByText(/Busy. The session/)).toBeNull();
});
test("closing the server failure hides that failure only", async () => {
  const move = {
    step: "failed" as const,
    reason: "failed" as const,
    computer: crypto.randomUUID(),
    name: "Desk",
    message: "First.",
  };
  const source = createMockSource({
    projects: [project("p1")],
    sessions: [session("old", { move })],
  });
  const { user } = renderApp({ source });
  await act(async () => showView({ kind: "session", id: "old" }));
  await user.click(button("Dismiss move notice"));
  expect(screen.queryByText(/First. The session/)).toBeNull();
  act(() => source.put({ sessions: [session("old", { move: { ...move, message: "Second." } })] }));
  expect(screen.getByText(/Second. The session/)).toBeTruthy();
});
test.each(["The folder there is another repository.", "Busy."])(
  "retry remembers folder and agent after %s",
  async (message) => {
    const { invite, user, dialog, start, remote, source } = await setup();
    invite.mockImplementation(acceptMove);
    const local = source.forMachine!("local");
    const state = local.getState()!;
    const folder = state.projects.find((p) => p.id === "000000000001/api-gateway")!;
    vi.spyOn(local, "getState").mockReturnValue({
      ...state,
      projects: [...state.projects, { ...folder, id: "000000000001/another", path: "/work/other" }],
    });
    vi.spyOn(remote, "listAgents").mockResolvedValue(
      ok([{ ...sampleAgents[0]!, id: "agent2", name: "Other agent" }]),
    );
    start.mockResolvedValue(failed(message));
    await dialog();
    for (const [name, value] of [
      ["Folder", "/work/other"],
      ["Agent", "Other agent"],
    ] as const) {
      await user.click(screen.getByRole("combobox", { name }));
      await user.click(await screen.findByRole("option", { name: value }));
    }
    if (message === "Busy.")
      await user.click(screen.getByRole("checkbox", { name: "Include my code" }));
    await user.click(button("Move"));
    await user.click(button("Try again"));
    expect((await screen.findByRole("combobox", { name: "Folder" })).textContent).toContain(
      "/work/other",
    );
    expect(screen.getByRole("combobox", { name: "Agent" }).textContent).toContain("Other agent");
    expect(
      screen.getByRole("checkbox", { name: "Include my code" }).getAttribute("aria-checked"),
    ).toBe("false");
  },
);

test("reopening after a move brings the saved draft to the destination once", async () => {
  const { user, source, dialog, workspace, unmount } = await setup();
  const from = draftFor(id, "local");
  const quote = { kind: "quote" as const, source: "You", text: "Check this" };
  act(() => from.update({ text: "/review Follow up", command: "/review", excerpts: [quote] }));
  await dialog();
  await user.click(button("Move"));
  await screen.findByText(/Packing ·/);
  unmount();
  await act(async () => vi.advanceTimersByTime(5100));
  const move = source.getState()!.sessions.find((s) => s.id === id)?.move;
  if (move?.step !== "done") throw Error("Move did not finish");
  const to = draftFor("000000000001/" + move.session, "000000000001");
  to.update({ text: "/check Already here", command: "/check" });
  renderApp({ workspace }).unmount();
  renderApp({ workspace });
  expect(to.read()).toMatchObject({
    text: "/check Already here\n/review Follow up",
    command: "/check",
    excerpts: [quote],
  });
  expect(from.read().text).toBe("");
});

test("a slower agent check leaves the first ready computer selected", async () => {
  const { workspace, source, remote, user, invite } = await setup();
  const other = "000000000002";
  act(() => workspace.store.desktop.retry(other));
  await machinesConnected(source, 3);
  const slow = deferred<Awaited<ReturnType<typeof remote.listAgents>>>();
  vi.spyOn(remote, "listAgents").mockReturnValue(slow.promise);
  const fast = vi.spyOn(source.forMachine!(other), "expectMove");
  await user.click(button("Session menu"));
  await user.click(await screen.findByRole("menuitem", { name: "Move to another computer…" }));
  await waitFor(() => expect(button("Move").hasAttribute("disabled")).toBe(false));
  await act(async () => slow.resolve(ok([...sampleAgents])));
  await user.click(button("Move"));
  expect(invite).not.toHaveBeenCalled();
  expect(fast).toHaveBeenCalledOnce();
});

test.each(["first attempt", "retry"])(
  "a second clone appearing during the %s requires a folder choice",
  async (attempt) => {
    const { source, remote, dialog, user, start } = await setup();
    await dialog();
    if (attempt === "retry") {
      start.mockResolvedValueOnce(failed("Busy.", "conflict"));
      await user.click(button("Move"));
      await user.click(button("Try again"));
    }
    await waitFor(() => expect(button("Move").hasAttribute("disabled")).toBe(false));
    const local = source.forMachine!("local");
    const state = local.getState()!;
    const folder = state.projects.find((p) => p.id === "000000000001/api-gateway")!;
    const other = {
      ...folder,
      id: "000000000001/other",
      path: "/work/other",
      sharedKey: undefined,
    };
    await act(async () => {
      vi.spyOn(local, "getState").mockReturnValue({
        ...state,
        projects: [...state.projects, other],
      });
      await remote.renameProject(folder.id, "First clone");
      vi.advanceTimersByTime(100);
    });
    expect(screen.getByRole("combobox", { name: "Folder" }).textContent).toContain(
      "Choose a folder",
    );
    expect(button("Move").hasAttribute("disabled")).toBe(true);
  },
);

test("losing the chosen folder requires choosing the remaining folder", async () => {
  const { invite, source, remote, user, dialog } = await setup();
  invite.mockImplementation(acceptMove);
  const local = source.forMachine!("local");
  const state = local.getState()!;
  const folder = state.projects.find((p) => p.id === "000000000001/api-gateway")!;
  const other = { ...folder, id: "000000000001/another", path: "/work/other" };
  const read = vi.spyOn(local, "getState").mockReturnValue({
    ...state,
    projects: [...state.projects, other],
  });
  const panel = await dialog();
  await user.click(await panel.findByRole("combobox", { name: "Folder" }));
  await user.click(await screen.findByRole("option", { name: folder.path }));
  await act(async () => {
    read.mockReturnValue({
      ...state,
      projects: [...state.projects.filter((p) => p !== folder), other],
    });
    await remote.removeProject(folder.id);
    vi.advanceTimersByTime(100);
  });
  expect(button("Move").hasAttribute("disabled")).toBe(true);
  await user.click(panel.getByRole("combobox", { name: "Folder" }));
  await user.click(await screen.findByRole("option", { name: "/work/other" }));
  expect(button("Move").hasAttribute("disabled")).toBe(false);
});

test("a saved draft asks for its archived session when it is absent on startup", async () => {
  const workspace = createWorkspace({});
  const { source } = workspace;
  const archived = "local/archived";
  draftFor(archived, "local").update({ text: "Waiting" });
  const lookup = vi.spyOn(source, "showReference");
  renderApp({ workspace });
  await machinesConnected(source, 2);
  expect(lookup.mock.calls.map(([key]) => key)).toContain(archived);
});

function movedSessions() {
  const machines: SourceMachine[] = ["local", forgeId, anvilId].map((key, i) => ({
    id: key,
    serverId: idOf(i),
    name: key,
    kind: i ? "ssh" : "local",
    active: true,
    connection: { source: "sample" },
    settings: null,
    archivedCount: null,
  }));
  const rows = machines.map((machine, i) =>
    session(machine.id + "/chat", {
      machine: machine.id,
      ...(i < 2 && {
        archivedAt: 1,
        move: { step: "done", computer: idOf(i + 1), name: machines[i + 1]!.name, session: "chat" },
      }),
    }),
  );
  const source = createMockSource({ projects: [project("p1")], sessions: rows });
  const read = source.getState;
  let state = { ...read()!, machines };
  source.subscribe(() => {
    state = { ...read()!, machines };
  });
  vi.spyOn(source, "getState").mockImplementation(() => state);
  const [a, b, c] = rows.map((row) => draftFor(row.id, row.machine));
  return { source, machines, first: a!, middle: b!, last: c! };
}

test.each([true, false])(
  "a draft follows two completed moves on restart (middle listed: %s)",
  (listed) => {
    const { source, first, middle, last } = movedSessions();
    const quote = { kind: "quote" as const, source: "You", text: "Remember" };
    first.update({ text: "Continue", excerpts: [quote] });
    source.showReference("local/chat")();
    if (listed) source.showReference(forgeId + "/chat")();
    renderApp({ source });
    expect(last.read()).toMatchObject({ text: "Continue", excerpts: [quote] });
    expect(first.read().text).toBe("");
    expect(middle.read().text).toBe("");
  },
);

test("reconnecting after missing all move progress transfers the current draft once", () => {
  const { source, middle, last } = movedSessions();
  source.showReference(forgeId + "/chat")();
  const rows = source.getState()!.sessions;
  const original = forgeId + "/chat";
  source.put({
    sessions: rows.map((row) =>
      row.id === original ? session(original, { machine: forgeId }) : row,
    ),
  });
  renderApp({ source });
  act(() => middle.update({ text: "While offline" }));
  act(() => source.put({ sessions: rows }));
  expect(last.read().text).toBe("While offline");
  expect(middle.read().text).toBe("");
  act(() => middle.update({ text: "Keep here" }));
  act(() => source.put({}));
  expect(middle.read().text).toBe("Keep here");
});

test("reconnecting looks up an unlisted original with a new draft", () => {
  const { source, machines, middle, last } = movedSessions();
  renderApp({ source });
  const [away] = machines.splice(1, 1);
  act(() => source.put({}));
  act(() => middle.update({ text: "While away" }));
  machines.splice(1, 0, away!);
  act(() => source.put({}));
  expect(last.read().text).toBe("While away");
});

test("a restored original ignores an older server's completed move", () => {
  const { source, middle, last } = movedSessions();
  const original = forgeId + "/chat";
  source.showReference(original)();
  const row = source.getState()!.sessions.find((s) => s.id === original)!;
  source.put({ sessions: [{ ...row, archivedAt: null }] });
  middle.update({ text: "Stay here" });
  renderApp({ source });
  expect(middle.read().text).toBe("Stay here");
  expect(last.read().text).toBe("");
});

test("reconnecting never follows an old upload away from the archived original", async () => {
  const { source, machines, middle, last } = movedSessions();
  const file = { id: "file", kind: "file" as const, name: "notes.txt", mediaType: null, size: 12 };
  middle.update({ chips: uploaded([file]) });
  const destination = machines.pop()!;
  const archived = forgeId + "/chat";
  source.showReference(archived)();
  renderApp({ source });
  await act(async () => showView({ kind: "session", id: archived }));
  act(() => {
    machines.push(destination);
    source.put({});
  });
  expect(currentView(getHistory())).toMatchObject({ id: archived });
  expect(last.read().note).toBeFalsy();
  expect(middle.read().chips).toMatchObject([{ file }]);
});

test.each([false, true])(
  "Move explains a signed-out destination and opens its agent settings (another agent switched off: %s)",
  async (off) => {
    const { remote, dialog, user } = await setup();
    const list = vi.spyOn(remote, "listAgents");
    if (!off) {
      list.mockResolvedValue(ok([]));
      const empty = await dialog();
      expect(empty.getByText("No agent ready")).toBeTruthy();
      expect(empty.queryByRole("button", { name: /Open Agents/ })).toBeNull();
      expect(empty.queryByText(/Draft text|Waiting messages/)).toBeNull();
      await user.click(empty.getByRole("button", { name: "Cancel" }));
    }
    list.mockResolvedValue(
      ok([
        { ...sampleAgents[0]!, name: "Codex", state: "signed-out", message: null },
        ...(off ? [{ ...sampleAgents[0]!, id: "other", name: "Other" }] : []),
      ]),
    );
    if (off) {
      const state = remote.getState()!;
      vi.spyOn(remote, "getState").mockReturnValue({
        ...state,
        settings: { ...state.settings!, agentPreferences: { other: { off: true } } },
      });
    }
    const panel = await dialog();
    expect(panel.getByText("Codex is signed out")).toBeTruthy();
    expect(button("Move").hasAttribute("disabled")).toBe(true);
    await user.click(panel.getByRole("button", { name: /Open Agents · build-linux/ }));
    expect(getOverlays().settings).toBe("agents");
    expect(await screen.findByRole("heading", { name: "Codex" })).toBeTruthy();
  },
);
test("Move explains that waiting messages arrive on hold", async () => {
  const { source, dialog } = await setup();
  const local = source.forMachine!("local");
  const state = local.getState()!;
  vi.spyOn(local, "getState").mockReturnValue({
    ...state,
    sessions: state.sessions.map((s) =>
      s.id === id ? { ...s, queue: { count: 1, version: 1 } } : s,
    ),
  });
  expect((await dialog()).getByText(/Waiting messages move on hold/)).toBeTruthy();
});

test.each([
  ["missing", "Codex is not installed"],
  ["outdated", "Codex needs an update"],
  ["unknown", "Check Codex again"],
] as const)("Move explains a %s agent", async (state, words) => {
  const { remote, dialog } = await setup();
  vi.spyOn(remote, "listAgents").mockResolvedValue(
    ok([{ ...sampleAgents[0]!, name: "Codex", state, message: "Check Codex again" }]),
  );
  const panel = await dialog();
  expect(panel.getByText(words)).toBeTruthy();
  expect(button("Move").hasAttribute("disabled")).toBe(true);
});

test("one unmatched clone still needs a choice and a history check", async () => {
  const { source, user, dialog, start } = await setup();
  const local = source.forMachine!("local");
  const state = local.getState()!;
  vi.spyOn(local, "getState").mockReturnValue({
    ...state,
    projects: state.projects.map((p) =>
      p.machine === "local" ? p : { ...p, sharedKey: "folder:other" },
    ),
  });
  const panel = await dialog();
  expect(panel.getByText("We’ll compare Git histories first.")).toBeTruthy();
  expect(button("Move").hasAttribute("disabled")).toBe(true);
  await user.click(panel.getByRole("combobox", { name: "Folder" }));
  await user.click(
    await screen.findByRole("option", {
      name: state.projects.find((p) => p.id === "000000000001/api-gateway")!.path,
    }),
  );
  await user.click(button("Move"));
  await waitFor(() =>
    expect(start).toHaveBeenCalledWith(expect.objectContaining({ compareHistory: true })),
  );
});

test("one computer still offers review and settings without approving", async () => {
  const source = createMockSource({
    projects: [project("p1")],
    sessions: [
      session("one", {
        moveProposal: { state: "offered", id: crypto.randomUUID(), reason: "Run a longer build" },
      }),
    ],
  });
  const raw = source.getState;
  const machines: SourceMachine[] = [
    {
      id: "local",
      name: "Desk",
      serverId: idOf(1),
      kind: "local",
      active: true,
      connection: { source: "sample" },
      settings: null,
      archivedCount: null,
    },
  ];
  let snapshot = { ...raw()!, machines };
  source.subscribe(() => {
    snapshot = { ...raw()!, machines };
  });
  vi.spyOn(source, "getState").mockImplementation(() => snapshot);
  const decide = vi.spyOn(source, "decideMove");
  const { user } = renderApp({ source });
  await act(async () => showView({ kind: "session", id: "one" }));
  expect(screen.getByText("Run a longer build")).toBeTruthy();
  await user.click(button("Review"));
  expect(button("Computer settings")).toBeTruthy();
  expect(button("Move").hasAttribute("disabled")).toBe(true);
  await user.click(button("Cancel"));
  expect(decide).not.toHaveBeenCalled();
  await user.click(button("Decline"));
  expect(decide).toHaveBeenCalledWith(expect.objectContaining({ decision: "decline" }));
});

test.each(["success", "failure", "cancel"])("cloning before a move · %s", async (outcome) => {
  const { user, source, remote, dialog, start, invite } = await setup();
  const local = source.forMachine!("local");
  const state = local.getState()!;
  vi.spyOn(local, "getState").mockReturnValue({
    ...state,
    projects: state.projects.filter((p) => p.machine === "local"),
  });
  const result = deferred<Awaited<ReturnType<typeof remote.bringProject>>>();
  const bring = vi.spyOn(remote, "bringProject").mockReturnValue(result.promise);
  invite.mockImplementation(acceptMove);
  const panel = await dialog();
  await user.click(panel.getByRole("button", { name: "Clone and move" }));
  expect(bring).toHaveBeenCalledWith({ address: expect.any(String) });
  expect(await screen.findByText(/Cloning /)).toBeTruthy();
  expect(screen.getByRole("textbox", { name: "Message" })).toBeTruthy();
  if (outcome === "cancel") await user.click(button("Cancel"));
  await act(async () =>
    result.resolve(
      outcome === "failure" ? failed("No space") : ok({ project: "000000000001/api-gateway" }),
    ),
  );
  if (outcome === "failure") {
    expect(await screen.findByText(/No space/)).toBeTruthy();
    expect(button("Try again")).toBeTruthy();
  }
  expect(start).toHaveBeenCalledTimes(outcome === "success" ? 1 : 0);
});

test("ready files get destination ids and merge without sending", async () => {
  const { source, remote } = await setup();
  const row = source.getState()!.sessions.find((s) => s.id === id)!;
  const next = session("000000000001/arrived", { machine: "000000000001" });
  const from = draftFor(row.id, row.machine);
  const to = draftFor(next.id, next.machine);
  const file = {
    id: "source-only",
    name: "test.txt",
    kind: "file" as const,
    mediaType: null,
    size: 2,
  };
  const sender = source.forMachine!("local");
  vi.spyOn(sender, "readMedia").mockResolvedValue(
    ok({ size: 2, version: file.id, bytes: new Uint8Array([12, 34]) }),
  );
  const upload = vi.spyOn(remote, "upload").mockResolvedValue(ok({ ...file, id: "destination" }));
  await act(async () => {
    from.update({ chips: uploaded([file]) });
    to.update({ text: "Existing" });
    followDraft(source, row, next);
  });
  expect(upload).toHaveBeenCalledOnce();
  expect(to.read()).toMatchObject({ text: "Existing", chips: [{ file: { id: "destination" } }] });
  expect(from.read().chips).toEqual([]);
});

test("waiting line comments become editable excerpts and the file limit is explicit", async () => {
  const { source } = await setup();
  const row = source.getState()!.sessions.find((s) => s.id === id)!;
  const next = session("000000000001/arrived", { machine: "000000000001" });
  const from = draftFor(row.id, row.machine);
  const to = draftFor(next.id, next.machine);
  const comments = commentsOf(id);
  act(() => {
    comments.open("demo.ts", { at: "0:2:4", side: "new", line: 5, code: "run()" });
    comments.write("Use this");
    comments.save();
    from.update({
      chips: uploaded(
        ["one", "two", "three"].map((name) => ({
          name,
          id: name,
          kind: "file" as const,
          mediaType: null,
          size: 20 * 1024 * 1024,
        })),
      ),
    });
  });
  expect(draftSummary(from, id, true)).toContain("Files staying here · three");
  await act(async () => {
    from.update({ chips: [] });
    followDraft(source, row, next);
    followDraft(source, row, next);
  });
  expect(to.read().excerpts).toEqual([
    { kind: "cited", source: "demo.ts, line 5", text: "run()", comment: "Use this" },
  ]);
  expect(comments.waiting()).toHaveLength(0);
});

test("an approved proposal waits for the answer and uses a fresh invitation to continue", async () => {
  const { source, remote, start, invite } = await setup();
  const state = source.getState()!;
  const row = state.sessions.find((s) => s.id === id)!;
  const computer = state.machines.find((machine) => machine.id === "000000000001")!.serverId!;
  const origin = state.machines.find((machine) => machine.id === "local")!.serverId!;
  const proposal = {
    id: crypto.randomUUID(),
    reason: "Use the larger disk",
    state: "offered" as const,
  };
  if (row.state === "needs-you") throw new Error("Unexpected question");
  const working = { ...row, state: "working" as const, moveProposal: proposal };
  let latest = state;
  const local = createMockSource({ projects: [project("p1")], sessions: [] });
  const decide = vi.spyOn(local, "decideMove").mockImplementation(async () => {
    latest = {
      ...state,
      sessions: [{ ...working, moveProposal: { ...proposal, state: "accepted", computer } }],
    };
    return ok(undefined);
  });
  const read = vi.spyOn(local, "getState").mockImplementation(() => latest);
  local.forMachine = source.forMachine;
  const inspect = vi.spyOn(local, "inspectMove").mockImplementation(() => source.inspectMove(id));
  invite.mockImplementation(acceptMove);
  const waiting = vi.fn();
  const prepared = prepareMove(
    local,
    {
      receiver: remote,
      session: working,
      computer,
      offer: {
        computer: origin,
        project: "000000000001/api-gateway",
        session: "s16",
        code: true,
        bytes: 1,
        resume: true,
        wanted: { agent: row.agent, model: null, thinkingLevel: null, mode: "ask" },
      },
    },
    new AbortController().signal,
    waiting,
  );
  await waitFor(() => expect(waiting).toHaveBeenCalledWith(expect.stringContaining("Waiting")));
  expect(decide).toHaveBeenCalledWith({
    id: proposal.id,
    computer,
    session: id,
    decision: "accept",
  });
  expect(inspect).not.toHaveBeenCalled();
  expect(invite).not.toHaveBeenCalled();
  latest = {
    ...state,
    sessions: [{ ...row, moveProposal: { ...proposal, state: "accepted", computer } }],
  };
  local.put({});
  const run = await prepared;
  expect(invite).toHaveBeenCalledWith(expect.objectContaining({ resume: true, bytes: 2000000 }));
  await run();
  expect(start).toHaveBeenCalledWith(expect.objectContaining({ proposal: proposal.id }));
  read.mockRestore();
  local.close?.();
});
