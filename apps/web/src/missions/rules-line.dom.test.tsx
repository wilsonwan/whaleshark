import {
  missionRuleChangesFeature,
  missionsFeature,
  type MissionRulesChange,
} from "@whaleshark/protocol";
import { act, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vite-plus/test";
import { changeProjectPane } from "../layout";
import { MissionError, projectKey } from "../sessions";
import { renderApp, showView } from "../test/app";
import { useFastClock } from "../test/fast-clock";
import { friends, missionId, ruleChangeId } from "../test/missions";
import { connectedState } from "../test/server";
import { createMockSource, type ItemDraft, session } from "../test/sessions";

beforeEach(useFastClock);

const place = { kind: "mission", machine: "local", id: missionId } as const;
const project = projectKey(place);
type Source = ReturnType<typeof createMockSource>;

const lineWith = (rules: Partial<MissionRulesChange> = {}): ItemDraft => ({
  id: "line",
  kind: "notice",
  text: "Words for an older app.",
  rules: {
    change: ruleChangeId,
    added: "- Ask before a release.",
    removed: "",
    undone: false,
    ...rules,
  },
  time: Date.now() - 60_000,
});

/** The sample project with only this line in its chat, and in two sessions that are no such chat. */
function sourceWith(rules: Partial<MissionRulesChange> = {}) {
  const { sample, mission } = friends();
  const line = [lineWith(rules)];
  const timelines = { ...sample.timelines, chat: line, copy: line };
  return createMockSource(
    { ...sample, sessions: [...sample.sessions, session("copy", { state: "done" })], timelines },
    { missions: [mission] },
  );
}

async function open(source: Source = sourceWith(), width = 1400) {
  const app = renderApp({ source, width });
  act(() => showView(place));
  await words();
  const store = source.missions!;
  await waitFor(() => expect(store.known(missionId)).toBeTruthy());
  return { ...app, source, store, call: vi.spyOn(store, "call") };
}

const words = (name = "Rules changed") => screen.findByRole("button", { name });
const show = () => screen.getByRole("button", { name: "Show the rules" });
const undo = () => screen.getByRole("button", { name: "Undo the change of the rules" });
const noUndo = () => screen.queryByRole("button", { name: "Undo the change of the rules" });
const pane = () => screen.queryByRole("complementary", { name: "Project pane" });
const rulesTab = () => within(pane()!).getByRole("tab", { name: "Rules" });
const isFocused = (element: () => HTMLElement) =>
  waitFor(() => expect(document.activeElement).toBe(element()));
const rulesOf = ({ missions }: Source) => missions!.known(missionId)?.mission.rules;
const undoCalls = (call: { mock: { calls: unknown[][] } }) =>
  call.mock.calls.filter(([method]) => method === "missions.undoRules");
const connectTo = (source: Source, features: string[], isLive = true) =>
  act(() =>
    source.missions!.sync({
      source: "server",
      live: isLive,
      state: connectedState(1, "0.0.0", features),
    } as Parameters<NonNullable<Source["missions"]>["sync"]>[0]),
  );

test("the words open what came in and what went out, each only when there is something", async () => {
  const added = "- Times in **minutes**.\n- Ask \u202efirst.";
  const { user } = await open(sourceWith({ added, removed: "- Times in hours." }));
  expect(screen.queryByText("Words for an older app.")).toBeNull();
  expect(screen.queryByRole("note", { name: "Session notice" })).toBeNull();
  const button = await words();
  expect(button.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByText("Added")).toBeNull();
  await user.click(button);
  expect(button.getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByText("Added").nextElementSibling!.textContent).toBe(added);
  expect(document.querySelector('[data-hidden-character="U+202E"]')).toBeTruthy();
  expect(screen.getByText("Taken out").nextElementSibling!.textContent).toBe("- Times in hours.");
  await user.click(button);
  expect(screen.queryByText("Added")).toBeNull();
});

test("nothing is said of what is empty", async () => {
  const { user } = await open();
  await user.click(await words());
  expect(screen.getByText("Added")).toBeTruthy();
  expect(screen.queryByText("Taken out")).toBeNull();
});

test.each([
  ["on another tab", { open: true, tab: "threads" }],
  ["closed", { open: false, tab: "decisions" }],
  ["closed on the rules", { open: false, tab: "rules" }],
])("Show opens the rules when the pane was %s", async (_, choice) => {
  const { user } = await open();
  act(() => changeProjectPane(project, choice));
  await user.click(show());
  await isFocused(rulesTab);
  expect(rulesTab().getAttribute("aria-selected")).toBe("true");
  expect(await words()).toBeTruthy();
});

test("Show opens the rules over an open thread, which stays open behind them", async () => {
  const { user } = await open();
  const thread = "invite".padEnd(22, "_");
  act(() => showView({ ...place, thread }));
  await waitFor(() => expect(document.querySelector('[data-conversation="invite"]')).toBeTruthy());
  await user.click(show());
  await isFocused(rulesTab);
  expect(rulesTab().getAttribute("aria-selected")).toBe("true");
});

test("in a narrow window the rules take the place of the chat", async () => {
  const { user } = await open(sourceWith(), 600);
  expect(pane()).toBeNull();
  await user.click(show());
  await isFocused(rulesTab);
  expect(screen.queryByRole("button", { name: "Rules changed" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Show the chat" }));
  expect(await words()).toBeTruthy();
  expect(pane()).toBeNull();
});

test("Undo asks nothing, cannot be pressed twice and leads the focus to Show", async () => {
  const { user, source, call, store } = await open();
  let go = () => {};
  const gate = new Promise<void>((resolve) => (go = resolve));
  const real = store.call.bind(store);
  call.mockRestore();
  const slow = vi.spyOn(store, "call").mockImplementation(async (...args) => {
    if (args[0] === "missions.undoRules") await gate;
    return real(...args);
  });
  await user.click(undo());
  expect(undo().getAttribute("aria-disabled")).toBe("true");
  expect(show()).toBeTruthy();
  await user.click(undo());
  expect(undoCalls(slow)).toEqual([
    ["missions.undoRules", { id: missionId, change: ruleChangeId }],
  ]);
  await act(async () => go());
  expect(await words("Change of the rules undone")).toBeTruthy();
  expect(noUndo()).toBeNull();
  await isFocused(show);
  expect(screen.getByText("The change of the rules was undone.").getAttribute("role")).toBe(
    "status",
  );
  await waitFor(() =>
    expect(rulesOf(source)).toBe("- Decide by yourself and write the decision down."),
  );
});

test("the words change where they are when another device undid it", async () => {
  const { source } = await open();
  act(() => void source.write("chat", lineWith({ undone: true })));
  expect(await words("Change of the rules undone")).toBeTruthy();
  expect(noUndo()).toBeNull();
  expect(screen.queryByText("The change of the rules was undone.")).toBeNull();
  expect(document.activeElement).not.toBe(show());
});

test("only this change goes when the rules were changed again, and else nothing does", async () => {
  const { user, source, store } = await open();
  const rules = "- Decide by yourself.\n- Ask before a release.\n- Never on Fridays.";
  await act(() => store.call("missions.update", { id: missionId, rules }));
  await user.click(undo());
  await waitFor(() => expect(rulesOf(source)).toBe("- Decide by yourself.\n- Never on Fridays."));
});

test("why it failed stands below the line, and Undo stays", async () => {
  const { user, store, source } = await open();
  await act(() => store.call("missions.update", { id: missionId, rules: "- Mine." }));
  await user.click(undo());
  expect((await screen.findByText(/changed again since/)).closest("[role=alert]")).toBeTruthy();
  expect(await words()).toBeTruthy();
  expect(undo().getAttribute("aria-disabled")).toBeNull();
  await waitFor(() => expect(rulesOf(source)).toBe("- Mine."));
});

test("a lost connection is told, and Undo cannot be pressed without one", async () => {
  const { user, source, call } = await open();
  call.mockImplementation(() => Promise.reject(new MissionError("The connection was lost.")));
  await user.click(undo());
  expect(
    (await screen.findByText("The connection was lost.")).closest("[role=alert]"),
  ).toBeTruthy();
  call.mockClear();
  connectTo(source, [missionsFeature, missionRuleChangesFeature]);
  expect(undo().getAttribute("aria-disabled")).toBeNull();
  connectTo(source, [missionsFeature, missionRuleChangesFeature], false);
  expect(undo().getAttribute("aria-disabled")).toBe("true");
  await user.click(undo());
  expect(undoCalls(call)).toEqual([]);
});

test("an older server has no Undo", async () => {
  const { user, source } = await open();
  connectTo(source, [missionsFeature]);
  expect(noUndo()).toBeNull();
  await user.click(show());
  await isFocused(rulesTab);
});

test("an archived project has no Undo", async () => {
  const { store } = await open();
  await act(() => store.call("missions.archive", { id: missionId, archived: true }));
  await waitFor(() => expect(noUndo()).toBeNull());
  expect(show()).toBeTruthy();
});

test("outside the chat of a project only the words stand there, with what changed", async () => {
  const { user } = await open();
  act(() => showView({ kind: "session", id: "copy" }));
  await waitFor(() => expect(document.querySelector('[data-conversation="copy"]')).toBeTruthy());
  await waitFor(() => expect(pane()).toBeNull());
  await user.click(await words());
  expect(screen.getByText("- Ask before a release.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Show the rules" })).toBeNull();
  expect(noUndo()).toBeNull();
});

test("it stays outside folded steps, and no time stands above it", async () => {
  localStorage.setItem("whaleshark.project-chat", JSON.stringify({ steps: true }));
  const { sample, mission } = friends();
  const step = (id: string): ItemDraft => ({
    id,
    kind: "tool",
    tool: {
      kind: "command",
      command: `echo ${id}`,
      output: "",
      outputTruncated: false,
      exitCode: 0,
    },
    status: "done",
    duration: 1,
    time: Date.now(),
  });
  const chat = [step("a"), lineWith(), step("b")];
  await open(
    createMockSource(
      { ...sample, timelines: { ...sample.timelines, chat } },
      { missions: [mission] },
    ),
  );
  expect(screen.getAllByRole("button", { name: /Ran a command/ })).toHaveLength(2);
  expect(document.querySelector('[data-moment="time"]')).toBeNull();
});
