import type { Desktop } from "../desktop";
import { hoverForTooltip } from "../test/tooltip";
import { writeSavedSetting } from "../saved-settings";
import { errorCode, maxMessageLength, messageKeysFeature } from "@whaleshark/protocol";
import { openAddProject, openCli, openSettings } from "../shell";
import { act, renderHook, screen, waitFor, within, fireEvent } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { useFastClock } from "../test/fast-clock";
import {
  noCapabilities,
  type Agent,
  type AgentState,
  type MachineSettings,
  type Project,
  type Session,
  appFailures,
  rememberIssue,
  useIssueLink,
  type StartOutcome,
  failed,
  ok,
  type Outcome,
} from "../sessions";
import { showView, currentView, getHistory } from "../history/history";
import { permissionModes, type PermissionMode } from "../permissions";
import { createMockSource, type MockOptions, sampleModels as mockModels } from "../sessions/mock";
import { newSessionView, renderApp } from "../test/app";
import { agentWith, allCapabilities, deferred } from "../test/agents";
import {
  agentButton,
  chooseAgent,
  chooseMode,
  closePicker,
  effortButton,
  shownMode,
  openModes,
  openPicker,
  pickerName,
  chooseModel,
  effort,
} from "../test/composer-picker";
import { connectedState } from "../test/server";
import { project, session } from "../test/sessions";
import { draftFor, resetDrafts, uploaded } from "../composer/drafts";
import { createWorkspace } from "../machines/workspace";
import { sampleBases } from "../sessions/mock-worktrees";
import { machinesConnected } from "../test/connections";
import { chooseTarget, pendingStart, startNewSession } from "./start";
import { newSessionKey, remember, resetNewSession } from "./memory";

beforeEach(useFastClock);

test("draft recovery during a desktop start leaves the sent message cleared", async () => {
  resetNewSession();
  const source = createMockSource({ projects: [project("p1")], sessions: [] });
  vi.spyOn(source, "startSession").mockResolvedValue({ outcome: "started", session: "late" });
  const draft = draftFor(newSessionKey, "local");
  const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("Full");
  });
  draft.update({ text: "Build" });
  write.mockRestore();
  const start = startNewSession(
    { ...source, forMachine: () => source },
    { project: "p1", agent: "a", text: "Build", mode: null, model: null, thinkingLevel: null },
    vi.fn(),
  );
  vi.advanceTimersByTime(5000);
  const pending = pendingStart(draft);
  await start;
  source.put({ sessions: [session("late", { project: "p1" })] });
  expect(draft.read().text).toBe("");
  expect(pending).toBe(true);
});

async function switchBeforeReply(outcome: StartOutcome) {
  resetNewSession();
  const source = createMockSource({ projects: [project("p1")], sessions: [] });
  const start = vi.spyOn(source, "startSession").mockResolvedValue(outcome);
  const recover = vi.fn(() => true);
  const draft = draftFor(newSessionKey, "local");
  draft.update({ text: "Build", issue: { project: "p1", number: 42 } });
  const pending = startNewSession(
    { ...source, forMachine: () => source },
    { project: "p1", agent: "a", text: "Build", mode: null, model: null, thinkingLevel: null },
    recover,
  );
  chooseTarget("lamp");
  await pending;
  return { draft, recover, key: start.mock.calls[0]![0].key };
}

test("after switching computers a lost reply goes to recovery with the original key", async () => {
  const { draft, recover, key } = await switchBeforeReply({
    outcome: "not-sent",
    session: "new",
    failure: { message: appFailures.timeout },
  });
  expect(recover).toHaveBeenCalledWith(
    { machine: "local", session: "new" },
    expect.objectContaining({ key, text: "Build", project: "p1" }),
    expect.anything(),
  );
  expect(draft.read().text).toBe("");
});

test("after switching computers the session keeps its skipped files", async () => {
  const copied = {
    files: 1,
    bytes: 4,
    limit: null,
    skippedCount: 1,
    skipped: [{ path: "extra", reason: "unfamiliar" }],
  };
  await switchBeforeReply({ outcome: "started", session: "new", copied });
  expect(draftFor("new", "local").read().copied).toEqual(copied);
});

test("after switching computers the session keeps its issue link", async () => {
  rememberIssue("p1", { number: 42, state: "open", stateReason: null });
  await switchBeforeReply({ outcome: "started", session: "new" });
  const { result } = renderHook(() => useIssueLink(session("new")));
  expect(result.current).toEqual({ number: 42, state: "open" });
});

const allModes = permissionModes.map((mode) => ({ mode, enforcedBy: "agent" as const }));

const agent = (
  id: string,
  state: AgentState = "ready",
  message: string | null = null,
  modes: Agent["modes"] = allModes,
): Agent => ({
  id,
  name: `Agent ${id}`,
  state,
  version: null,
  message: state === "ready" ? null : (message ?? `${id} cannot run`),
  modes,
  capabilities: noCapabilities,
});

const quiet: MockOptions = { agent: { reply: () => [], followUp: () => [] } };

function start({
  projects = [project("p1", "alpha"), project("p2", "beta")],
  sessions = [] as Session[],
  agents = [agent("a"), agent("b")],
  settings,
  desktop,
}: {
  desktop?: Desktop;
  projects?: Project[];
  sessions?: Session[];
  agents?: Agent[];
  settings?: MachineSettings | null;
} = {}) {
  const source = createMockSource({ projects, sessions, settings }, { ...quiet, agents });
  return { ...renderApp({ source, desktop }), source };
}

type Rendered = ReturnType<typeof start>;

const field = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
const send = () => screen.getByRole<HTMLButtonElement>("button", { name: "Send" });
const projectPicker = () => screen.getByRole("combobox", { name: "Folder" });
const sessionView = () => document.querySelector('[data-view="session"]');
const sidebarButton = (name: string) =>
  within(screen.getByRole("complementary", { name: "Sidebar" })).getByRole("button", { name });

async function listed() {
  await waitFor(() => expect(pickerName()).not.toContain("Loading"));
}

async function show(view: Parameters<typeof showView>[0]) {
  await act(async () => {
    showView(view);
    await Promise.resolve();
  });
}

async function choose(user: Rendered["user"], picker: HTMLElement, name: string | RegExp) {
  await user.click(picker);
  await user.click(await screen.findByRole("option", { name }));
  await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
}

async function withTemporarySecret() {
  const { user, source } = start();
  vi.spyOn(source, "getConnection").mockReturnValue({
    source: "server",
    live: true,
    machine: "test machine",
    tooOld: false,
    state: connectedState(1, undefined, ["message-secrets"]),
  });
  const create = vi.spyOn(source, "startSession");
  await listed();
  await user.click(screen.getByRole("button", { name: "Add to the message" }));
  await user.click(await screen.findByRole("menuitem", { name: "Add secret" }));
  const form = within(await screen.findByRole("dialog", { name: "Add secret" }));
  await user.type(form.getByLabelText("Secret value"), "admin");
  await user.type(form.getByLabelText("Variable name"), "PASSWORD");
  await user.click(form.getByRole("button", { name: "Add secret" }));
  expect(field().value).toBe("🔒PASSWORD");
  return { user, create };
}

test("replacing a new task removes its temporary value from the start request", async () => {
  const { create } = await withTemporarySecret();
  fireEvent.change(field(), { target: { value: "nothing secret" } });
  fireEvent.keyDown(field(), { key: "Enter" });
  await waitFor(() => expect(create).toHaveBeenCalledOnce());
  expect(create.mock.calls[0]![0].secrets).toBeUndefined();
});

test("a conflicting value can be edited before creating a session", async () => {
  const { user, create } = await withTemporarySecret();
  fireEvent.change(field(), { target: { value: "Log in as admin with 🔒PASSWORD" } });
  fireEvent.keyDown(field(), { key: "Enter" });
  expect(create).not.toHaveBeenCalled();
  expect(screen.getByText(/Remove the secret value/)).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "PASSWORD" }));
  expect(await screen.findByLabelText("Secret value")).toHaveProperty("value", "admin");
});

test("a folder can use a computer-disabled preference and reset without losing it", async () => {
  const startAgent = { agent: "b", model: null, thinkingLevel: null, fast: false };
  const { source } = start({
    projects: [{ ...project("p1"), startAgent, agentOverrides: { b: true } }],
    settings: {
      defaultPermissionMode: "ask",
      defaultProjectTrust: "ask",
      agentPreferences: { b: { off: true } },
    },
  });
  await waitFor(() => expect(pickerName()).toContain("Agent b"));
  await act(async () => {
    await source.setProjectChoices("p1", { agentOverride: { agent: "b", enabled: null } });
  });
  expect(pickerName()).toContain("Agent a");
  expect(source.getState()?.projects[0]?.startAgent).toEqual(startAgent);
  await act(() => source.updateSettings({ agentPreferences: {} }));
  expect(pickerName()).toContain("Agent b");
});

test("live folder changes fall back, keep an all-off draft and lead to the right switches", async () => {
  const { source, user } = start();
  await listed();
  await user.type(field(), "Keep this");
  for (const id of ["a", "b"]) {
    await act(async () => {
      await source.setProjectChoices("p1", { agentOverride: { agent: id, enabled: false } });
    });
    if (id === "a") expect(pickerName()).toContain("Agent b");
  }
  expect(field().value).toBe("Keep this");
  expect(send().getAttribute("aria-disabled")).toBe("true");
  await user.click(await screen.findByRole("button", { name: "Choose folder agents" }));
  expect(currentView(getHistory())).toMatchObject({ kind: "project", id: "p1" });
  const toggle = await screen.findByRole("switch", { name: "Agent a in this folder" });
  await waitFor(() => expect(document.activeElement).toBe(toggle));
  await user.click(toggle);
  await user.click(screen.getByRole("button", { name: "New session here" }));
  await listed();
  expect(field().value).toBe("Keep this");
  expect(send().getAttribute("aria-disabled")).toBeNull();
});

describe("opening the New session view", () => {
  test("is what the app shows with no session open, with its question, and Send works once the message has text", async () => {
    const { user } = start();
    await listed();
    expect(newSessionView()).toBeTruthy();
    const main = screen.getByRole("main");
    expect(within(main).getAllByText("New session").length).toBeGreaterThan(0);
    expect(within(main).getByRole("heading", { name: "What should your agent do?" })).toBeTruthy();
    expect(field().placeholder).toBe("Describe a task or ask a question");
    await user.type(field(), "   {Enter}");
    expect(send().getAttribute("aria-disabled")).toBe("true");
    expect(send().getAttribute("aria-description")).toBe("Write a message");
    expect(newSessionView()).toBeTruthy();
    await user.type(field(), "Hello");
    expect(send().getAttribute("aria-disabled")).toBeNull();
  });

  test("Whaleshark returns home with the unsent draft, the sidebar button and Ctrl+N show it with the composer focused, and Back returns to the session", async () => {
    const { user } = start({ sessions: [session("s1", { title: "Fix it", project: "p2" })] });
    await user.type(field(), "Unsent");
    await show({ kind: "session", id: "s1" });
    expect(newSessionView()).toBeNull();
    await user.click(sidebarButton("Whaleshark"));
    expect(newSessionView()).toBeTruthy();
    expect(field().value).toBe("Unsent");
    expect(projectPicker().textContent).toContain("alpha");
    await waitFor(() => expect(document.activeElement).toBe(field()));
    await show({ kind: "session", id: "s1" });
    await user.click(sidebarButton("New session"));
    expect(newSessionView()).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(field()));
    await show({ kind: "session", id: "s1" });
    await user.keyboard("{Control>}n{/Control}");
    expect(newSessionView()).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(field()));
    await user.click(screen.getByRole("button", { name: "Go back" }));
    expect(newSessionView()).toBeNull();
    expect(within(screen.getByRole("main")).getByText("Fix it")).toBeTruthy();
  });
});

describe("the project picker", () => {
  test("an archived pin cannot be a default or a choice until it comes back", async () => {
    writeSavedSetting("sidebar.pinnedFolders", ["project:p2", "project:p1"]);
    const beta = project("p2", "beta");
    const { user, source } = start({
      projects: [project("p1", "alpha"), { ...beta, archived: true }],
    });
    act(() => remember({ project: "p2" }));
    await listed();
    expect(projectPicker().textContent).toBe("alpha");
    await user.type(field(), "Build in alpha");
    expect(projectPicker().textContent).toBe("alpha");
    expect(send().getAttribute("aria-disabled")).not.toBe("true");
    await user.click(projectPicker());
    expect((await screen.findAllByRole("option")).map((row) => row.textContent)).toEqual([
      "alpha",
      "Add a folder…",
      "No folder",
    ]);
    await user.keyboard("{Escape}");
    act(() => source.put({ projects: [beta] }));
    await user.click(projectPicker());
    expect((await screen.findAllByRole("option"))[0]?.textContent).toBe("beta");
  });

  test("bringing back the only folder re-enables the same draft without switching to No folder", async () => {
    const alpha = project("p1", "alpha");
    const { user, source } = start({ projects: [alpha] });
    const create = vi.spyOn(source, "startSession");
    await listed();
    await user.type(field(), "Stay here");
    act(() => source.put({ projects: [{ ...alpha, archived: true }] }));
    await user.keyboard("{Enter}");
    expect(create).not.toHaveBeenCalled();
    await user.click(projectPicker());
    expect((await screen.findAllByRole("option")).map((row) => row.textContent)).toEqual([
      "Add a folder…",
      "No folder",
    ]);
    await user.keyboard("{Escape}");
    act(() => source.put({ projects: [alpha] }));
    expect(projectPicker().textContent).toBe("alpha");
    expect(screen.queryByText(/Choose another folder or bring this one back/)).toBeNull();
    await user.click(send());
    expect(create).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ project: "p1", text: "Stay here" }),
    );
  });

  test("a remote archive keeps the draft and attachment until another folder is chosen", async () => {
    const { user, source } = start({
      agents: [{ ...agent("a"), capabilities: { ...noCapabilities, files: true } }],
    });
    const create = vi.spyOn(source, "startSession");
    await listed();
    await user.type(field(), "Keep my notes");
    const draft = draftFor(newSessionKey, "local");
    const chips = uploaded([{ id: "note", name: "notes", size: 1, kind: "file", mediaType: null }]);
    act(() => draft.update({ chips }));
    act(() => source.put({ projects: [{ ...project("p1", "alpha"), archived: true }] }));
    expect(screen.getByText(/Choose another folder or bring this one back/)).toBeTruthy();
    expect(projectPicker().textContent).toContain("Choose a folder");
    expect(send().getAttribute("aria-disabled")).toBe("true");
    await user.click(send());
    expect(create).not.toHaveBeenCalled();
    expect(field().value).toBe("Keep my notes");
    expect(draft.read().chips).toEqual(chips);
    await choose(user, projectPicker(), "beta");
    await user.click(send());
    expect(create).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ project: "p2", text: "Keep my notes", attachments: ["note"] }),
    );
  });

  test("the picker still puts pins first and skips missing pins with a different manual sidebar order", async () => {
    writeSavedSetting("sidebar.folderOrder", [
      "project:p4",
      "project:p1",
      "project:p3",
      "project:p2\nshared:folder:beta",
    ]);
    writeSavedSetting("sidebar.folderOrderMode", "manual");
    writeSavedSetting("sidebar.pinnedFolders", [
      "project:gone",
      "shared:folder:beta",
      "project:p3",
    ]);
    const { user } = start({
      projects: [
        project("p1", "alpha"),
        { ...project("p2", "beta"), sharedKey: "folder:beta" },
        project("p3", "gamma"),
        project("p4", "delta"),
      ],
    });
    await listed();
    await user.click(projectPicker());
    expect((await screen.findAllByRole("option")).map((option) => option.textContent)).toEqual([
      "beta",
      "gamma",
      "alpha",
      "delta",
      "Add a folder…",
      "No folder",
    ]);
  });
  test("is labelled Project, starts on the first project, lists every project by name, and then starts on the project of the last session opened", async () => {
    const { user } = start({ sessions: [session("s1", { project: "p2" })] });
    await listed();
    expect(projectPicker().textContent).toContain("alpha");
    await user.click(projectPicker());
    const options = await screen.findAllByRole("option");
    expect(options.map((option) => option.textContent)).toEqual([
      "alpha",
      "beta",
      "Add a folder…",
      "No folder",
    ]);
    await user.keyboard("{Escape}");
    await show({ kind: "session", id: "s1" });
    await show({ kind: "new" });
    await listed();
    expect(projectPicker().textContent).toContain("beta");
  });

  test("starts with no folder and moves the session from its menu", async () => {
    const { user, source } = start({ projects: [] });
    await listed();
    expect(projectPicker().textContent).toBe("No folder");
    expect(screen.queryByRole("combobox", { name: "Folder or worktree" })).toBeNull();
    await user.type(field(), "Hello{Enter}");
    await waitFor(() => expect(sessionView()).toBeTruthy());
    expect(source.getState()?.projects[0]?.withoutFolder).toBe(true);
    await user.click(screen.getByRole("button", { name: "Session menu" }));
    expect(screen.queryByText("Linked PRs and issues")).toBeNull();
    await user.click(await screen.findByText("Make it a folder"));
    const dialog = within(await screen.findByRole("dialog", { name: "Make it a folder" }));
    await user.type(dialog.getByLabelText("Name"), "Notes");
    await user.click(dialog.getByRole("button", { name: "Make it a folder" }));
    await waitFor(() => expect(source.getState()?.projects[0]?.name).toBe("Notes"));
    expect(source.getState()?.projects[0]?.withoutFolder).toBeUndefined();
  });

  test.each([false, true])(
    "goes from no folder to the first folder added, unless a message was begun: %s",
    async (begun) => {
      const { user, source } = start({ projects: [] });
      await listed();
      expect(projectPicker().textContent).toBe("No folder");
      if (begun) await user.type(field(), "Hello");
      act(() => source.put({ projects: [project("p1", "alpha")] }));
      expect(projectPicker().textContent).toBe(begun ? "No folder" : "alpha");
    },
  );

  test("with no projects, says to add one in place of the pickers, and the field stays", async () => {
    const source = createMockSource(
      { projects: [], sessions: [] },
      { ...quiet, agents: [agent("a")] },
    );
    vi.spyOn(source, "getConnection").mockReturnValue({
      source: "server",
      live: true,
      machine: "test machine",
      tooOld: false,
      state: connectedState(1, undefined, []),
    });
    const { user } = renderApp({ source });
    const main = screen.getByRole("main");
    expect(await within(main).findByText("Add a folder to start a session")).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "Folder" })).toBeNull();
    await user.type(field(), "Hello");
    expect(send().disabled).toBe(true);
    await user.click(within(main).getByRole("button", { name: "Add folder" }));
    await screen.findByRole("dialog", { name: "Add folder" });
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    act(() => source.put({ projects: [project("p1", "alpha")] }));
    expect(within(main).queryByText("Add a folder to start a session")).toBeNull();
    expect(projectPicker().textContent).toContain("alpha");
  });
});

describe("the agent picker", () => {
  test("starts on the first ready agent, and leaves out one that is not installed and is not in use", async () => {
    const { user } = start({
      agents: [agent("a", "missing", "a is not installed."), agent("b"), agent("c", "outdated")],
    });
    await listed();
    expect(pickerName()).toContain("Agent b");
    const dialog = await openPicker(user);
    expect(dialog.queryByRole("button", { name: "Agent a" })).toBeNull();
    expect(agentButton("Agent b")).toBeTruthy();
    expect(agentButton("Agent c")).toBeTruthy();
  });

  test("lists an installed agent that cannot run with its own mark and a warning badge, its full reason and a link to it in Settings, and lets it be picked", async () => {
    const { user } = start({
      agents: [agent("a"), agent("b", "signed-out", "Sign in to b, then try again.\nMore detail.")],
    });
    await listed();
    await openPicker(user);
    const button = agentButton("Agent b");
    expect(button.disabled).toBe(false);
    expect(button.title).toContain("Sign in to b, then try again.");
    const badge = button.querySelector('[aria-label="Signed out"]');
    expect(badge).toBeTruthy();
    expect(agentButton("Agent a").querySelector('[aria-label="Signed out"]')).toBeNull();
    await user.click(button);
    expect(pickerName()).toContain("model, Agent b");
    const note = screen.getByRole("note", { name: "Agent b problem" });
    expect(note.textContent).toContain("Sign in to b, then try again.\nMore detail.");
    expect(within(note).getByRole("button", { name: "Try again" })).toBeTruthy();
    await user.click(within(note).getByRole("button", { name: "Open in Settings" }));
    expect(await screen.findByRole("heading", { name: "Agent b" })).toBeTruthy();
  });

  test("says it is loading while the list is on its way", async () => {
    const source = createMockSource({ projects: [project("p1")], sessions: [] });
    let reply: (outcome: Outcome<readonly Agent[]>) => void = () => {};
    vi.spyOn(source, "listAgents").mockReturnValue(new Promise((resolve) => (reply = resolve)));
    renderApp({ source });
    expect(pickerName()).toContain("Loading agents");
    await act(async () => reply(ok([agent("a")])));
    expect(pickerName()).toContain("Agent a");
  });

  test("shows the failure's message with Try again, which lists again", async () => {
    const source = createMockSource({ projects: [project("p1")], sessions: [] }, quiet);
    const list = vi
      .spyOn(source, "listAgents")
      .mockResolvedValueOnce(failed("The server did not answer in time"))
      .mockResolvedValue(ok([agent("a")]));
    const { user } = renderApp({ source });
    const dialog = await openPicker(user);
    expect(await dialog.findByText("The server did not answer in time")).toBeTruthy();
    expect(pickerName()).toContain("No agent available");
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(pickerName()).toContain("Agent a"));
    expect(list).toHaveBeenCalledTimes(2);
  });
});

describe("the permission mode picker", () => {
  const withDefault = (defaultPermissionMode: PermissionMode): MachineSettings => ({
    defaultPermissionMode,
    defaultProjectTrust: "ask",
  });
  const nearlyAll = [
    { mode: "ask", enforcedBy: "app" },
    { mode: "accept-edits", enforcedBy: "agent" },
    { mode: "full-access", enforcedBy: "app" },
  ] as const;

  test("lists only the agent's modes in ladder order", async () => {
    const { user } = start({ agents: [agent("a", "ready", null, nearlyAll), agent("b")] });
    await listed();
    expect((await openModes(user)).map((mode) => mode.ariaLabel!.split(":")[0])).toEqual([
      "Ask for everything",
      "Accept edits",
      "Full access",
    ]);
  });

  test("keeps the choice when the agent changes, and goes to the nearest stricter mode for one that lacks it", async () => {
    const { user } = start({
      settings: withDefault("auto"),
      agents: [agent("a"), agent("b", "ready", null, nearlyAll)],
    });
    await listed();
    await chooseAgent(user, "Agent b");
    expect(shownMode()).toBe("Accept edits");
    await chooseAgent(user, "Agent a");
    expect(shownMode()).toBe("Auto");
    await chooseMode(user, "Ask for everything");
    await chooseAgent(user, "Agent b");
    expect(shownMode()).toBe("Ask for everything");
  });

  test("an agent with only looser modes waits for a choice, and Send says why", async () => {
    const { user } = start({
      settings: withDefault("ask"),
      agents: [agent("a", "ready", null, [{ mode: "full-access", enforcedBy: "app" }])],
    });
    await listed();
    await user.type(field(), "Hello");
    const why = "Agent a does not offer Ask for everything. Choose a permission level to start.";
    expect(screen.getByText(why)).toBeTruthy();
    expect(send().getAttribute("aria-disabled")).toBe("true");
    expect(send().getAttribute("aria-description")).toBe(why);
    await chooseMode(user, "Full access");
    expect(screen.queryByText(why)).toBeNull();
    expect(send().getAttribute("aria-disabled")).toBeNull();
  });
});

describe("what was chosen last", () => {
  const again = {
    settings: {
      defaultPermissionMode: "full-access",
      defaultProjectTrust: "ask" as const,
      newSessionAgent: null,
    },
  };

  test("holds after sending and after the app starts again, until its default changes", async () => {
    const first = start(again);
    await listed();
    await chooseAgent(first.user, "Agent b");
    await chooseMode(first.user, "Auto");
    await first.user.type(field(), "Hello");
    await first.user.click(send());
    await waitFor(() => expect(sessionView()).toBeTruthy());
    await show({ kind: "new" });
    await waitFor(() => expect(pickerName()).toContain("Agent b"));
    await openModes(first.user);
    expect(shownMode()).toBe("Auto");
    first.unmount();

    const second = start(again);
    await waitFor(() => expect(pickerName()).toContain("Agent b"));
    await openModes(second.user);
    expect(shownMode()).toBe("Auto");
    await act(() => second.source.updateSettings({ defaultPermissionMode: "accept-edits" }));
    expect(shownMode()).toBe("Accept edits");
    expect(pickerName()).toContain("Agent b");
    await act(() => second.source.updateSettings({ defaultPermissionMode: "full-access" }));
    expect(shownMode()).toBe("Full access");
    const preset = { agent: "a", model: null, thinkingLevel: null, fast: false };
    await act(() => second.source.updateSettings({ newSessionAgent: preset }));
    expect(pickerName()).toContain("Agent a");
  });
});

describe("sending", () => {
  test("Return can add a line to the first message and Cmd+Enter starts the session", async () => {
    writeSavedSetting("composer.returnKey", "newline");
    const { user, source } = start({ desktop: { platform: "macos" } });
    const starts = vi.spyOn(source, "startSession");
    await listed();
    await user.type(field(), "Add{Enter}tests");
    expect(starts).not.toHaveBeenCalled();
    await hoverForTooltip(send());
    expect(screen.getByText("Cmd+Enter", { selector: "kbd" })).toBeTruthy();
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    expect(starts).toHaveBeenCalledWith(expect.objectContaining({ text: "Add\ntests" }));
  });

  test("Enter starts the session with the trimmed text, in the chosen project with the chosen agent and mode", async () => {
    const { user, source } = start();
    const starts = vi.spyOn(source, "startSession");
    await listed();
    await choose(user, projectPicker(), "beta");
    await chooseAgent(user, "Agent b");
    await chooseMode(user, "Accept edits");
    await closePicker(user);
    await user.type(field(), "  Add a test{Shift>}{Enter}{/Shift}now ");
    expect(field().value).toBe("  Add a test\nnow ");
    await user.keyboard("{Enter}");
    expect(starts).toHaveBeenCalledOnce();
    expect(starts).toHaveBeenCalledWith({
      project: "p2",
      agent: "b",
      text: "Add a test\nnow",
      key: expect.any(String),
      mode: "accept-edits",
      model: null,
      thinkingLevel: null,
    });
  });

  test("a first message longer than the server takes stays in the box, with plain words", async () => {
    const { user, source } = start();
    const startSession = vi.spyOn(source, "startSession");
    await listed();
    fireEvent.change(field(), { target: { value: "x".repeat(maxMessageLength + 1) } });
    await user.type(field(), "{Enter}");
    expect(
      screen.getByText("This message is too long. Shorten it to 100,000 characters."),
    ).toBeTruthy();
    expect(field().value).toHaveLength(maxMessageLength + 1);
    expect(startSession).not.toHaveBeenCalled();
  });

  test("a first message accepted without a key is not repeated after an upgrade", async () => {
    const { user, source } = start();
    const again = vi.spyOn(source, "send").mockResolvedValue(ok(undefined));
    vi.spyOn(source, "startSession").mockImplementation(async () => {
      source.put({ sessions: [session("new")] });
      source.write("new", { id: "first", kind: "user", text: "Do it", time: Date.now() });
      vi.spyOn(source, "getConnection").mockReturnValue({
        source: "server",
        live: true,
        machine: "test machine",
        tooOld: false,
        state: connectedState(2, undefined, [messageKeysFeature]),
      });
      return { outcome: "not-sent", session: "new", failure: { message: appFailures.timeout } };
    });
    await listed();
    await user.type(field(), "Do it{Enter}");
    await waitFor(() => expect(sessionView()).toBeTruthy());
    expect(again).not.toHaveBeenCalled();
    expect(screen.queryByRole("list", { name: "Messages that are not sent" })).toBeNull();
  });

  test("a first message without an answer goes again with its key, and not back into a box", async () => {
    const { user, source } = start();
    const startSession = vi.spyOn(source, "startSession").mockImplementation(async ({ agent }) => {
      source.put({ sessions: [session("new", { agent })] });
      return {
        outcome: "not-sent",
        session: "new",
        keyed: true,
        failure: { message: appFailures.timeout },
      };
    });
    const again = vi.spyOn(source, "send").mockResolvedValue(ok(undefined));
    vi.spyOn(source, "getConnection").mockReturnValue({
      source: "server",
      live: true,
      machine: "test machine",
      tooOld: false,
      state: connectedState(1, undefined, [messageKeysFeature]),
    });
    await listed();
    await user.type(field(), "Do it{Enter}");
    await waitFor(() => expect(sessionView()).toBeTruthy());
    const { key } = startSession.mock.calls[0]![0];
    expect(key).toMatch(/^[0-9a-f-]{36}$/);
    await waitFor(() =>
      expect(again).toHaveBeenCalledExactlyOnceWith("new", "Do it", "start", [], undefined, key),
    );
    expect(field().value).toBe("");
    expect(screen.queryByText(appFailures.timeout)).toBeNull();
  });

  test("a start that succeeds opens the session with its composer focused, and the draft is cleared", async () => {
    const { user, source } = start();
    await listed();
    await user.type(field(), "Do it");
    await user.click(send());
    await waitFor(() => expect(sessionView()).toBeTruthy());
    expect(newSessionView()).toBeNull();
    const added = source.getState()!.sessions[0]!;
    await waitFor(() => expect(document.activeElement).toBe(field()));
    expect(field().placeholder).toBe("Message Agent a");
    expect(
      within(screen.getByRole("region", { name: "Conversation" })).getByRole("article", {
        name: "You",
      }).textContent,
    ).toContain("Do it");
    expect(added.project).toBe("p1");
    await user.click(screen.getByRole("button", { name: "Go back" }));
    expect(field().value).toBe("");
  });

  test("keeps the text, disables Send and says it is starting until the source lists the session, showing nothing of it before", async () => {
    const { user, source } = start();
    const starts = vi
      .spyOn(source, "startSession")
      .mockResolvedValue({ outcome: "started", session: "late" });
    await listed();
    await user.type(field(), "Hello");
    await user.click(send());
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe("Starting the session"),
    );
    expect(field().value).toBe("Hello");
    expect(field().readOnly).toBe(true);
    expect(send().disabled).toBe(true);
    await user.keyboard("{Enter}{Enter}");
    await user.click(send());
    expect(starts).toHaveBeenCalledOnce();
    expect(newSessionView()).toBeTruthy();
    act(() => source.put({ sessions: [session("late", { title: "Late one" })] }));
    await waitFor(() => expect(sessionView()).toBeTruthy());
    expect(within(screen.getByRole("main")).getByText("Late one")).toBeTruthy();
  });

  test("a start that creates no session keeps the view and the text, shows the message, and lists agents again", async () => {
    const { user, source } = start();
    const list = vi.spyOn(source, "listAgents");
    vi.spyOn(source, "startSession").mockResolvedValue({
      outcome: "not-started",
      failure: { message: "Claude Code is not installed.", code: "agent_unavailable" },
    });
    await listed();
    await user.type(field(), "Please");
    await user.click(send());
    const line = await screen.findByText("Claude Code is not installed.");
    expect(line.closest("[aria-live]")!.getAttribute("aria-live")).toBe("polite");
    expect(screen.getByRole("status").textContent).toBe("");
    expect(newSessionView()).toBeTruthy();
    expect(field().value).toBe("Please");
    await waitFor(() => expect(list).toHaveBeenCalledOnce());
    await listed();
    await user.type(field(), "!");
    expect(screen.queryByText("Claude Code is not installed.")).toBeNull();
  });
});

describe("choosing the machine", () => {
  const build = "000000000001";
  const picker = (name: string) => screen.getByRole("combobox", { name });
  const message = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
  const send = () => screen.getByRole<HTMLButtonElement>("button", { name: "Send" });
  const write = (value: string) => fireEvent.change(message(), { target: { value } });
  const view = () => currentView(getHistory());

  async function sample() {
    const workspace = createWorkspace({});
    const { user } = renderApp({ workspace });
    await machinesConnected(workspace.source, 2);
    const here = workspace.source.forMachine!("local");
    const there = workspace.source.forMachine!(build);
    async function choose(name: string, option: RegExp) {
      await user.click(picker(name));
      await user.click(await screen.findByRole("option", { name: option }));
    }
    async function chooseEffort(name: string) {
      effortButton()!.focus();
      await user.keyboard("{Enter}{End}");
      expect(effort()).toBe(name);
      await closePicker(user);
    }
    async function expectChoices(choices: { mode: string; model: string; effort: string | null }) {
      const dialog = await openPicker(user);
      expect(shownMode()).toBe(choices.mode);
      expect(
        (await dialog.findByRole("button", { name: new RegExp("^" + choices.model) })).getAttribute(
          "aria-pressed",
        ),
      ).toBe("true");
      expect(effort() ?? null).toBe(choices.effort);
      await closePicker(user);
    }
    return {
      chooseEffort,
      expectChoices,
      here,
      there,
      user,
      remote: () => choose("Connection", /^build-linux/),
      local: () => choose("Connection", /^workstation/),
    };
  }

  test("Connection keeps focus when the new session changes computer", async () => {
    const { local, remote } = await sample();
    await local();
    await remote();
    expect(picker("Connection").textContent).toContain("build-linux");
    await waitFor(() => expect(document.activeElement === picker("Connection")).toBe(true));
  });

  test("Applies to keeps focus when Automations changes computer", async () => {
    const { user } = await sample();
    act(() => showView({ kind: "schedules", machine: "local" }));
    await user.click(picker("Applies to"));
    await user.click(await screen.findByRole("option", { name: /^build-linux/ }));
    await waitFor(() => expect(document.activeElement === picker("Applies to")).toBe(true));
  });

  test("Connection keeps focus when Add project changes computer", async () => {
    const { remote } = await sample();
    act(() => openAddProject("elsewhere", "local"));
    await remote();
    await waitFor(() => expect(document.activeElement === picker("Connection")).toBe(true));
  });

  test("a picked model goes along to another connection that has it", async () => {
    const { local, remote, user, expectChoices } = await sample();
    await local();
    await expectChoices({ mode: "Full access", model: "Sample large", effort: "High" });
    await chooseModel(user, /^Sample small/);
    await remote();
    await expectChoices({ mode: "Full access", model: "Sample small", effort: null });
    expect(screen.queryByText(/is not on|is not offered/)).toBeNull();
  });

  test("a picked level goes along with its model to another connection that has it", async () => {
    const { local, remote, user, chooseEffort, expectChoices } = await sample();
    await local();
    await chooseModel(user, /^Sample small/);
    await chooseModel(user, /^Sample large/);
    await chooseEffort("High");
    await remote();
    await expectChoices({ mode: "Full access", model: "Sample large", effort: "High" });
  });

  test("a picked permission mode goes along to another connection that has it", async () => {
    const { local, remote, user } = await sample();
    await local();
    await chooseMode(user, "Ask for everything");
    await remote();
    await openModes(user);
    expect(shownMode()).toBe("Ask for everything");
    expect(screen.queryByText(/is not on|is not offered/)).toBeNull();
  });

  test("a line says when another connection does not have the picked model or permission mode", async () => {
    const { local, remote, there, user } = await sample();
    await local();
    await chooseModel(user, /^Sample small/);
    await chooseModel(user, /^Sample large/);
    await chooseMode(user, "Ask for everything");
    vi.spyOn(there, "listModels").mockResolvedValue(
      ok(mockModels["sample-ready"]!.filter((model) => model.id !== "sample-large")),
    );
    vi.spyOn(there, "listAgents").mockResolvedValue(
      ok([
        {
          ...agentWith("sample-ready", allCapabilities),
          name: "Sample agent",
          modes: [
            { mode: "accept-edits", enforcedBy: "agent" },
            { mode: "full-access", enforcedBy: "agent" },
          ],
        },
      ]),
    );
    await remote();
    expect(
      await screen.findByText(
        "Sample large is not on build-linux; using Sample agent. Sample agent does not offer Ask for everything. Choose a permission level to start.",
      ),
    ).toBeTruthy();
    await chooseModel(user, /^Sample small/);
    expect(screen.queryByText(/is not on build-linux/)).toBeNull();
  });

  test.each(["current", "saved"])(
    "visiting another folder keeps the %s computer's draft in its own folder",
    async (computer) => {
      const { remote, local, there, user } = await sample();
      await remote();
      await user.click(picker("Folder"));
      await user.click(await screen.findByRole("option", { name: "whaleshark" }));
      write("Keep this here");
      if (computer === "saved") await local();
      await show({ kind: "session", id: build + "/s02" });
      await user.keyboard("{Control>}n{/Control}");
      if (computer === "saved") await remote();
      expect(message().value).toBe("Keep this here");
      const start = vi.spyOn(there, "startSession");
      await user.click(send());
      await waitFor(() =>
        expect(start).toHaveBeenCalledWith(
          expect.objectContaining({ project: build + "/whaleshark", text: "Keep this here" }),
        ),
      );
    },
  );

  test("a shared pin leads the remote folder picker and chooses the copy on that computer", async () => {
    writeSavedSetting("sidebar.pinnedFolders", ["shared:github.com/acme/whaleshark"]);
    const { remote, there, user } = await sample();
    await remote();
    await user.click(picker("Folder"));
    const options = await screen.findAllByRole("option");
    expect(options[0]!.textContent).toBe("whaleshark");
    await user.click(options[0]!);
    const start = vi.spyOn(there, "startSession").mockResolvedValue({
      outcome: "not-sent",
      failure: { message: "Declined" },
      session: build + "/s01",
    });
    write("remote text");
    await waitFor(() => expect(send().disabled).toBe(false));
    await act(async () => {
      fireEvent.click(send());
    });
    expect(start).toHaveBeenCalledWith(expect.objectContaining({ project: build + "/whaleshark" }));
  });

  test("with several projects and none chosen, nothing loads, and choosing one offers where to work", async () => {
    const { remote, there, user } = await sample();
    const list = vi.spyOn(there, "listBases");
    draftFor("", build).update({ text: "Written before a project was chosen" });
    await remote();
    expect(picker("Folder").textContent).toBe("Choose a folder");
    expect(screen.queryByText("Loading worktree bases…")).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Folder or worktree" })).toBeNull();
    expect(list).not.toHaveBeenCalled();
    await user.click(picker("Folder"));
    const [first, second] = await screen.findAllByRole("option");
    expect(second!.textContent).not.toBe("Add a folder…");
    await user.click(first!);
    expect(await screen.findByRole("combobox", { name: "Folder or worktree" })).toBeTruthy();
    expect(list).toHaveBeenCalled();
  });

  test("the first draft survives restart when the retry cannot be stored", async () => {
    const { there, remote } = await sample();
    await remote();
    const session = build + "/s01";
    vi.spyOn(there, "startSession").mockResolvedValue({
      outcome: "not-sent",
      session,
      failure: { message: appFailures.connection_lost },
    });
    vi.spyOn(there, "queue").mockReturnValue(new Promise(() => {}));
    write("Keep this");
    await waitFor(() => expect(send().disabled).toBe(false));
    const set = localStorage.setItem.bind(localStorage);
    const limit = vi.spyOn(Storage.prototype, "setItem").mockImplementation((key, value) => {
      if (key.startsWith("whaleshark.unsent."))
        throw new DOMException("Full", "QuotaExceededError");
      set(key, value);
    });
    await act(async () => {
      fireEvent.click(send());
    });
    limit.mockRestore();
    expect(view()).toEqual({ kind: "session", id: session });
    expect.soft(draftFor(session, build).read().failure).toMatch(/New session/);
    resetDrafts();
    expect(draftFor("", build).read().text).toBe("Keep this");
  });

  test("a recovered quote counts towards the first message and goes out once", async () => {
    const { there, remote } = await sample();
    await remote();
    const start = vi
      .spyOn(there, "startSession")
      .mockResolvedValue({ outcome: "started", session: build + "/s01" });
    act(() =>
      draftFor("", build).update({ excerpts: [{ kind: "quote", source: "Agent", text: "Same" }] }),
    );
    write("x".repeat(maxMessageLength));
    await waitFor(() => expect(send().disabled).toBe(false));
    await act(async () => {
      fireEvent.click(send());
    });
    expect(start).not.toHaveBeenCalled();
    expect(screen.getByText(/too long with the words/)).toBeTruthy();
    write("Why?");
    await act(async () => {
      fireEvent.click(send());
    });
    expect(start.mock.calls[0]?.[0].text).toBe("> Same\n\nWhy?");
    expect(draftFor("", build).read().excerpts).toEqual([]);
  });

  test("a large paste uploads only to the chosen computer and starts with its file", async () => {
    const { there, here, remote } = await sample();
    const local = vi.spyOn(here, "upload");
    const upload = vi.spyOn(there, "upload");
    const start = vi.spyOn(there, "startSession");
    await remote();
    await waitFor(() => expect(screen.getByLabelText("Choose files or images")).toBeTruthy());
    const text = "a".repeat(5001);
    fireEvent.paste(message(), { clipboardData: { files: [], getData: () => text } });
    await screen.findByRole("group", { name: /Pasted text.*ready/ });
    expect(upload).toHaveBeenCalledOnce();
    expect(local).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(send());
    });
    expect(start.mock.calls[0]?.[0].attachments).toHaveLength(1);
  });

  test("a remote start that is not sent acts only on the whole project and the right drafts", async () => {
    const { there, here, remote } = await sample();
    const original = vi.spyOn(here, "startSession");
    const session = build + "/s01";
    const start = vi
      .spyOn(there, "startSession")
      .mockResolvedValue({ outcome: "not-sent", failure: { message: "Declined" }, session });
    write("local text");
    await remote();
    write("remote text");
    await waitFor(() => expect(send().disabled).toBe(false));
    const project = picker("Folder").textContent!.split(" · ")[0];
    await act(async () => {
      fireEvent.click(send());
    });
    expect(start).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ project: build + "/" + project, text: "remote text" }),
    );
    expect(original).not.toHaveBeenCalled();
    expect(draftFor("", "local").read().text).toBe("local text");
    expect(view()).toEqual({ kind: "session", id: session });
    expect(draftFor("", build).read().text).toBe("");
    expect(draftFor(session, build).read().text).toBe("remote text");
  });
});

describe("choosing a worktree", () => {
  function setup(bases = sampleBases()) {
    const source = createMockSource({
      projects: [project("p1"), project("p2")],
      sessions: [],
      bases: { p1: bases },
    });
    return source;
  }
  const message = () => screen.getByRole("textbox", { name: "Message" });
  const send = () => screen.getByRole<HTMLButtonElement>("button", { name: "Send" });
  const place = () => screen.getByRole("combobox", { name: "Folder or worktree" });
  const picker = (name = "Base") => screen.getByRole("combobox", { name });
  function enabled() {
    const bases = sampleBases();
    bases.defaults.worktreeByDefault = true;
    return bases;
  }
  test("the project default, tab order and searchable branches", async () => {
    const bases = enabled();
    bases.default = { kind: "remote", remote: "elsewhere", branch: "old", fetch: false };
    bases.local = [
      ...bases.local,
      ...Array.from({ length: 10 }, (_, i) => ({ branch: "feature-" + i })),
    ];
    bases.truncated = true;
    bases.omitted = 2;
    const source = setup(bases);
    const { user } = renderApp({ source });
    await screen.findByRole("combobox", { name: "Base" });
    expect(screen.queryByRole("textbox", { name: "Branch" })).toBeNull();
    expect(place().textContent).toBe("In a new worktree");
    expect(picker().textContent).toContain("elsewhere/old");
    expect(screen.queryByRole("checkbox", { name: "Fetch first" })).toBeNull();
    picker("Folder").focus();
    for (const element of [place(), picker()]) {
      await user.tab();
      expect(document.activeElement).toBe(element);
    }
    await user.click(picker());
    const search = await screen.findByPlaceholderText("Search branches…");
    expect(screen.getByText(/More branches not shown.*2 names/)).toBeTruthy();
    expect(screen.getAllByRole("option", { name: /^main/ })).toHaveLength(1);
    expect(screen.getByRole("option", { name: "main Current" })).toBeTruthy();
    await user.type(search, "feature-9");
    expect(screen.getAllByRole("option")).toHaveLength(1);
    expect(screen.getByRole("option", { name: "feature-9" })).toBeTruthy();
    await user.clear(search);
    await user.click(screen.getByRole("option", { name: "main Current" }));
    expect(screen.queryByRole("checkbox", { name: "Fetch first" })).toBeNull();
    const start = vi.spyOn(source, "startSession").mockResolvedValue({
      outcome: "not-started",
      failure: { code: "not_found", message: "No subfolder" },
    });
    await user.type(message(), "hello{Enter}");
    expect(start.mock.calls[0]?.[0].worktree).toEqual({ base: { kind: "local", branch: "main" } });
    expect(await screen.findByText("No subfolder")).toBeTruthy();
    expect(screen.queryByText("Start without fetching")).toBeNull();
    await user.click(picker("Folder"));
    await user.click(await screen.findByRole("option", { name: "p2" }));
    await waitFor(() => expect(place().textContent).toBe("In the folder"));
  });
  test("a worktree can start at the current commit without a branch", async () => {
    const commit = "a".repeat(40);
    const source = setup({
      ...enabled(),
      current: { branch: null, commit },
      default: { kind: "current" },
    });
    renderApp({ source });
    const base = await screen.findByRole("combobox", { name: "Base" });
    expect(base.textContent).toContain(`No branch · ${commit}`);
  });
  test("a new repository starts in the folder until the first commit", async () => {
    const source = setup({
      ...sampleBases(),
      current: { branch: "main", commit: null },
      local: [],
      remote: [],
      default: { kind: "current" },
    });
    const { user } = renderApp({ source });
    await screen.findByText("You can use a worktree after the first commit.");
    await user.type(message(), "hello");
    expect(send().disabled).toBe(false);
    expect(place().textContent).toBe("In the folder");
  });
  test("a project without Git is said as it is, with nothing to try again", async () => {
    const source = setup();
    vi.spyOn(source, "listBases").mockResolvedValue(failed("No Git", "not_a_repository"));
    const { user } = renderApp({ source });
    expect(
      await screen.findByText("This folder does not use Git. Sessions work in the folder itself."),
    ).toBeTruthy();
    expect(screen.queryByText("Try again")).toBeNull();
    await user.type(message(), "plain");
    expect(send().disabled).toBe(false);
  });
  test("a failure explains the disabled choice and can be retried", async () => {
    const source = setup();
    vi.spyOn(source, "listBases").mockResolvedValueOnce(failed("Git is busy"));
    const { user } = renderApp({ source });
    expect((await screen.findByText("Git is busy")).tabIndex).toBe(0);
    expect(place().hasAttribute("data-disabled")).toBe(true);
    await user.type(message(), "plain");
    expect(send().disabled).toBe(false);
    await user.click(screen.getByText("Try again"));
    await user.click(place());
    await user.click(await screen.findByRole("option", { name: "In a new worktree" }));
    expect(picker()).toBeTruthy();
  });
  test.each([
    ["origin", 1440, 900],
    ["upstream", 1920, 1080],
    ["upstream", 2560, 1440],
    ["upstream", 3840, 2160],
  ] as const)(
    "a pull request keeps its project and branch on %s after restart at %i × %i before the first fetch",
    async (remote, width, height) => {
      const source = setup();
      const base = { kind: "remote", remote, branch: "main" } as const;
      const sourceInfo =
        remote === "upstream"
          ? { source: { owner: "acme", name: "widget", remote, branch: "main", base: "release" } }
          : {};
      const kept = draftFor(newSessionKey, "local");
      kept.belongsTo("p1");
      kept.update({
        text: "Work on it",
        from: { project: "p1", kind: "pullRequest", number: 7, ...sourceInfo },
        base,
      });
      resetDrafts();
      const start = vi.spyOn(source, "startSession").mockResolvedValue({
        outcome: "not-started",
        failure: { message: "Later" },
      });
      renderApp({ source, width, height });
      expect((await screen.findByRole("combobox", { name: "Base" })).textContent).toContain(
        remote + "/main",
      );
      act(() => remember({ draft: "Work on it" }));
      await waitFor(() => expect(send().disabled).toBe(false));
      expect((message() as HTMLTextAreaElement).value).toBe("Work on it");
      expect(pickerName()).toContain("Agent and model");
      expect(effortButton()).toBeTruthy();
      expect(shownMode()).toBeTruthy();
      fireEvent.click(send());
      await waitFor(() =>
        expect(start).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({
            project: "p1",
            from: { kind: "pullRequest", number: 7, ...sourceInfo },
            worktree: { base: expect.objectContaining(base) },
          }),
        ),
      );
    },
  );
  test("fetch retry preserves every input except fetch, needs a press and goes away on edit", async () => {
    const source = setup(enabled());
    const start = vi.spyOn(source, "startSession").mockResolvedValue({
      outcome: "not-started",
      failure: { message: "Sign in first", code: "fetch_failed" },
    });
    const { user } = renderApp({ source });
    await user.type(message(), "hello");
    act(() =>
      draftFor(newSessionKey, "local").update({
        chips: uploaded([{ id: "upload", name: "note", size: 1, kind: "file", mediaType: null }]),
      }),
    );
    await user.click(send());
    expect(start).toHaveBeenCalledTimes(1);
    const original = start.mock.calls[0]![0];
    const base = { kind: "remote", remote: "origin", branch: "main", fetch: true };
    expect(original.worktree).toEqual({ base });
    expect(original.attachments).toEqual(["upload"]);
    expect(screen.getByText("Sign in first")).toBeTruthy();
    await user.click(await screen.findByText("Start without fetching"));
    expect(start.mock.calls[1]?.[0]).toEqual({
      ...original,
      key: expect.any(String),
      worktree: { base: { ...base, fetch: false } },
    });
    expect(screen.queryByText("Start without fetching")).toBeNull();
    await user.click(send());
    await screen.findByText("Start without fetching");
    await user.type(message(), "2");
    expect(screen.queryByText("Start without fetching")).toBeNull();
  });
  test("a first send failure shows the copy notice with only five paths and the total remaining", async () => {
    const source = setup(enabled());
    vi.spyOn(source, "startSession").mockImplementation(async () => {
      source.put({ sessions: [session("new")] });
      return {
        outcome: "not-sent",
        session: "new",
        failure: { code: "fetch_failed", message: "Send failed" },
        copied: {
          files: 3,
          bytes: 1,
          limit: null,
          skippedCount: 25,
          skipped: Array.from({ length: 20 }, (_, i) => ({
            path: "file" + i,
            reason: "unfamiliar",
          })),
        },
      };
    });
    const { user } = renderApp({ source });
    await user.type(message(), "test{Enter}");
    expect(await screen.findByText("Send failed")).toBeTruthy();
    expect(screen.getByText(/3 files copied/)).toBeTruthy();
    expect(screen.getAllByText(/unfamiliar/)).toHaveLength(5);
    expect(screen.getByText("20 more skipped")).toBeTruthy();
    expect(screen.queryByText("Start without fetching")).toBeNull();
  });

  test("preparation starts once per choice and Send passes the UUID without waiting", async () => {
    const source = setup(enabled());
    const prepare = vi
      .spyOn(source, "prepareWorktree")
      .mockImplementation(() => new Promise(() => {}));
    const release = vi.spyOn(source, "releaseWorktree");
    const start = vi
      .spyOn(source, "startSession")
      .mockResolvedValue({ outcome: "not-started", failure: { message: "Keep typing" } });
    const { user } = renderApp({ source });
    await screen.findByRole("combobox", { name: "Base" });
    await user.type(message(), "first");
    expect(prepare).not.toHaveBeenCalled();
    act(() => openSettings("worktrees"));
    const toggle = await screen.findByRole("switch", { name: "Prepare worktrees while typing" });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    await user.click(toggle);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(prepare).toHaveBeenCalledOnce());
    await user.type(message(), " draft");
    expect(prepare).toHaveBeenCalledOnce();
    const first = prepare.mock.calls[0]!;
    expect(first).toEqual(["p1", expect.objectContaining({ kind: "remote" }), expect.any(String)]);
    await user.click(picker());
    await user.click(await screen.findByRole("option", { name: "main Current" }));
    expect(release).toHaveBeenCalledWith("p1", first[2]);
    expect(prepare).toHaveBeenCalledTimes(2);
    const second = prepare.mock.calls[1]!;
    expect(second[2]).not.toBe(first[2]);
    await user.clear(message());
    expect(release).toHaveBeenCalledWith("p1", second[2]);
    await user.type(message(), "   ");
    expect(prepare).toHaveBeenCalledTimes(2);
    await user.type(message(), "go{Enter}");
    expect(prepare).toHaveBeenCalledTimes(3);
    expect(start.mock.calls[0]?.[0].worktree).toEqual({
      base: { kind: "local", branch: "main" },
      preparation: prepare.mock.calls[2]![2],
    });
    expect(await screen.findByText("Keep typing")).toBeTruthy();
    expect((message() as HTMLTextAreaElement).value).toContain("go");
  });
  test("an older computer hides preparation and starts normally", async () => {
    const source = setup(enabled());
    vi.spyOn(source, "getConnection").mockReturnValue({
      source: "server",
      live: true,
      machine: "test machine",
      tooOld: false,
      state: connectedState(1, undefined, []),
    });
    const prepare = vi.spyOn(source, "prepareWorktree");
    const start = vi
      .spyOn(source, "startSession")
      .mockResolvedValue({ outcome: "not-started", failure: { message: "Try later" } });
    const { user } = renderApp({ source });
    await screen.findByRole("combobox", { name: "Base" });
    act(() => openSettings("worktrees"));
    await screen.findByRole("switch", { name: "Fetch first" });
    expect(screen.queryByRole("switch", { name: "Prepare worktrees while typing" })).toBeNull();
    await user.keyboard("{Escape}");
    await user.type(message(), "hello{Enter}");
    expect(prepare).not.toHaveBeenCalled();
    expect(start.mock.calls[0]?.[0].worktree).toEqual({
      base: { kind: "remote", remote: "origin", branch: "main", fetch: true },
    });
  });
  test("remote worktree fetch follows the Worktrees settings", async () => {
    const bases = enabled();
    bases.default = { kind: "remote", remote: "origin", branch: "main", fetch: false };
    const source = setup(bases);
    const start = vi.spyOn(source, "startSession").mockResolvedValue({
      outcome: "not-started",
      failure: { code: "not_found", message: "No folder" },
    });
    const { user } = renderApp({ source });
    await screen.findByRole("combobox", { name: "Base" });
    act(() => openSettings("worktrees"));
    const toggle = await screen.findByRole("switch", { name: "Fetch first" });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    await user.click(toggle);
    await user.keyboard("{Escape}");
    await user.type(message(), "hello{Enter}");
    expect(start.mock.calls[0]?.[0].worktree).toEqual({
      base: { ...bases.default, fetch: false },
    });
  });
});

test.each(["listed", "dismissed", "removed"])(
  "a command line conversation waits for its session: %s",
  async (outcome) => {
    const { user, source } = start();
    vi.spyOn(source, "listCli").mockResolvedValue(
      ok({
        missing: false,
        conversations: [
          {
            id: "c",
            agent: "codex",
            name: "Codex",
            folder: "/code/coast",
            title: "Coast",
            active: false,
            updated: 0,
          },
        ],
      }),
    );
    vi.spyOn(source, "continueCli").mockResolvedValue(ok("late"));
    await user.click(await screen.findByText("Continue from the command line"));
    await user.click(await screen.findByText("Coast"));
    act(() => source.put({ projects: [project("coast")] }));
    expect(screen.getByRole("dialog")).toBeTruthy();
    if (outcome === "removed") {
      act(() => source.remove({ sessions: ["late"] }));
      expect(await screen.findByText("This session is gone.")).toBeTruthy();
      expect(currentView(getHistory()).kind).toBe("new");
      return;
    }
    if (outcome === "dismissed") await user.keyboard("{Escape}");
    act(() => source.put({ sessions: [session("late", { project: "coast" })] }));
    if (outcome === "dismissed") {
      expect(currentView(getHistory()).kind).toBe("new");
      return;
    }
    expect(currentView(getHistory())).toEqual({ kind: "session", id: "late" });
    await waitFor(() => expect(document.activeElement === field()).toBe(true));
  },
);

test.each([true, false])(
  "find a command line conversation and confirm before sharing it, existing folder: %s",
  async (existing) => {
    const { user, source } = start(
      existing ? {} : { projects: [project("p1", "alpha", "/code/elsewhere")] },
    );
    const row = {
      id: "c1",
      agent: "codex",
      name: "Codex",
      folder: "/code/p1",
      title: "Tide chart",
      active: true,
      updated: Date.now() - 120000,
    };
    vi.spyOn(source, "listCli").mockResolvedValue(
      ok({
        missing: true,
        home: "/code",
        conversations: [row, { ...row, id: "c2", active: false, title: "Map", folder: "/code/p2" }],
      }),
    );
    const take = vi.spyOn(source, "continueCli").mockImplementation(async () => {
      if (existing) source.put({ sessions: [session("taken")] });
      return ok("taken");
    });
    await user.click(await screen.findByText("Continue from the command line"));
    const dialog = within(await screen.findByRole("dialog"));
    await dialog.findByText("Map");
    expect(dialog.getByText("~/p1")).toBeTruthy();
    expect(dialog.getAllByText("2m")).toHaveLength(2);
    await user.click(dialog.getByRole("checkbox"));
    expect(dialog.queryByText("Map")).toBeNull();
    await user.type(dialog.getByRole("searchbox"), "lake");
    expect(dialog.queryByText("Tide chart")).toBeNull();
    await user.clear(dialog.getByRole("searchbox"));
    await user.click(dialog.getByRole("checkbox"));
    take.mockResolvedValueOnce(failed("Recently active", errorCode.conflict));
    await user.click(dialog.getByText("Map"));
    await user.click(await dialog.findByText("Back"));
    take.mockResolvedValueOnce(failed("This folder is gone.", errorCode.notFound));
    await user.click(dialog.getByText("Map"));
    await dialog.findByText("This folder is gone.");
    expect(dialog.queryByText("Map")).toBeNull();
    take.mockClear();
    take.mockResolvedValueOnce(failed("Still open", errorCode.conflict));
    const held = "Another program has this conversation open. Close it there and try again.";
    take.mockResolvedValueOnce(failed(held, errorCode.conflict));
    take.mockResolvedValueOnce(failed("Trust this folder.", errorCode.trustRequired));
    const add = vi.spyOn(source, "addProject").mockResolvedValue(ok(project("p1")));
    const trust = vi.spyOn(source, "setProjectTrust");
    await user.click(dialog.getByText("Tide chart"));
    expect(take).toHaveBeenCalledWith("c1", false);
    await user.click(await dialog.findByText("Continue anyway"));
    expect((await dialog.findByRole("alert")).textContent).toBe(held);
    await user.click(dialog.getByRole("button", { name: "Try again" }));
    expect(take).toHaveBeenNthCalledWith(3, "c1", true);
    await user.click(await screen.findByRole("button", { name: "Trust" }));
    if (existing) expect(add).not.toHaveBeenCalled();
    else expect(add).toHaveBeenCalledWith("/code/p1");
    expect(trust).toHaveBeenCalledWith("p1", "trusted");
    expect(take).toHaveBeenCalledTimes(4);
    expect(take).toHaveBeenCalledWith("c1", true);
    if (!existing) {
      act(() => source.put({ projects: [project("p1")] }));
      act(() => source.put({ sessions: [session("taken")] }));
    }
    await waitFor(() =>
      expect(currentView(getHistory())).toMatchObject({ kind: "session", id: "taken" }),
    );
    await waitFor(() => expect(document.activeElement === field()).toBe(true));
  },
);

test.each([true, false])(
  "command line trust uses the connected computer, folder added: %s",
  async (added) => {
    const root = createMockSource({ projects: [], sessions: [] });
    vi.spyOn(root, "getConnection").mockReturnValue({
      source: "server",
      live: false,
      machine: "Desk",
      tooOld: false,
      state: { state: "not-running", socket: "", machine: "Desk", connectedBefore: true },
    });
    const remote = createMockSource({ projects: [], sessions: [] });
    vi.spyOn(remote, "listCli").mockResolvedValue(
      ok({
        missing: false,
        conversations: [
          {
            id: "c",
            agent: "copilot",
            name: "Copilot",
            folder: "/code/p1",
            title: "Tides",
            active: true,
            updated: 0,
          },
        ],
      }),
    );
    vi.spyOn(remote, "continueCli").mockResolvedValue(
      failed("Trust this folder.", errorCode.trustRequired),
    );
    vi.spyOn(remote, "addProject").mockResolvedValue(
      added ? ok(project("p1")) : failed("Cannot add this folder."),
    );
    const { user } = renderApp({ source: root });
    act(() => openCli(remote));
    await user.click(await screen.findByText("Tides"));
    expect(remote.continueCli).toHaveBeenCalledWith("c", false);
    if (!added) {
      expect(await screen.findByText("Cannot add this folder.")).toBeTruthy();
      return;
    }
    for (const name of ["Trust", "Don't trust"])
      expect((await screen.findByRole("button", { name })).hasAttribute("disabled")).toBe(false);
  },
);

const tide = {
  id: "old",
  agent: "codex",
  name: "Codex",
  folder: "/code/p1",
  title: "Tides",
  active: false,
  updated: 0,
};

test("the first lock refusal explains how to retry without confirming again", async () => {
  const { source, user } = start();
  const held = "Another program has this conversation open. Close it there and try again.";
  vi.spyOn(source, "listCli").mockResolvedValue(ok({ missing: false, conversations: [tide] }));
  const take = vi.spyOn(source, "continueCli").mockResolvedValue(failed(held, errorCode.conflict));
  act(() => openCli(source));
  const dialog = within(await screen.findByRole("dialog"));
  await user.click(await dialog.findByText("Tides"));
  expect((await dialog.findByRole("alert")).textContent).toBe(held);
  await user.click(dialog.getByRole("button", { name: "Try again" }));
  expect(take).toHaveBeenNthCalledWith(2, tide.id, true);
});

test("a long command line list leaves room for search and reports missing sources", async () => {
  const { source } = start();
  const listing = {
    missing: false,
    conversations: Array.from({ length: 80 }, (_, i) => ({ ...tide, id: String(i) })),
    problems: [
      { name: "Atlas", reason: "signed-out" as const },
      { name: "Harbor", reason: "unreadable" as const },
    ],
  };
  vi.spyOn(source, "listCli").mockResolvedValue(ok(listing));
  act(() => openCli(source));
  const dialog = within(await screen.findByRole("dialog"));
  await dialog.findByText("Show more");
  expect.soft(dialog.getByRole("searchbox").classList.contains("shrink-0")).toBe(true);
  expect.soft(dialog.queryByText("Atlas is signed out.")).toBeTruthy();
  expect(dialog.queryByText("Could not read conversations from Harbor.")).toBeTruthy();
});

async function reopenCli() {
  const { source, user } = start();
  const next = deferred<void>();
  vi.spyOn(source, "listCli")
    .mockResolvedValueOnce(ok({ missing: false, conversations: [tide] }))
    .mockImplementationOnce(async () => {
      await next.promise;
      return ok({
        missing: true,
        conversations: [{ ...tide, id: "b", title: "Tide map" }, tide],
        problems: [{ name: "Atlas", reason: "signed-out" as const }],
      });
    });
  const open = () => act(() => openCli(source));
  open();
  await screen.findByText("Tides");
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  open();
  return { source, user, next };
}

test("a failed attempt to open a cached conversation stays visible after refresh", async () => {
  const { source, user, next } = await reopenCli();
  vi.spyOn(source, "continueCli").mockResolvedValue(failed("Cannot open Tides."));
  await user.click(screen.getByText("Tides"));
  await screen.findByText("Cannot open Tides.");
  await act(async () => next.resolve());
  expect(screen.queryByText("Cannot open Tides.")).toBeTruthy();
});

test("reopening shows the previous list and holds the row under the pointer during refresh", async () => {
  const { next } = await reopenCli();
  const row = screen.getByText("Tides");
  fireEvent.pointerOver(row);
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "tid" } });
  await act(async () => next.resolve());
  expect(screen.queryByText("Tide map")).toBeNull();
  expect(screen.queryByText("Atlas is signed out.")).toBeTruthy();
  const missing = screen.getByText(/Some folders are missing/);
  expect(row.compareDocumentPosition(missing) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  fireEvent.pointerOut(row);
  await screen.findByText("Tide map");
});

function reconnectCli(source: Rendered["source"]) {
  const status = (id: number) => ({
    source: "server" as const,
    live: true,
    machine: "Desk",
    tooOld: false,
    state: connectedState(id),
  });
  const connection = vi.spyOn(source, "getConnection").mockReturnValue(status(1));
  const listeners = new Set<() => void>();
  vi.spyOn(source, "subscribeConnection").mockImplementation((listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  });
  return () =>
    act(async () => {
      connection.mockReturnValue(status(2));
      for (const notify of listeners) notify();
    });
}

test.each(["confirmation", "trust"])(
  "reconnecting clears an older server's pending %s",
  async (step) => {
    const { source, user } = start();
    const reconnect = reconnectCli(source);
    vi.spyOn(source, "listCli")
      .mockResolvedValueOnce(ok({ missing: false, conversations: [{ ...tide, active: true }] }))
      .mockResolvedValue(ok({ missing: false, conversations: [{ ...tide, id: "new" }] }));
    const take = vi
      .spyOn(source, "continueCli")
      .mockResolvedValueOnce(failed("Still open", errorCode.conflict))
      .mockResolvedValue(failed("Trust", errorCode.trustRequired));
    act(() => openCli(source));
    const dialog = within(await screen.findByRole("dialog"));
    await user.click(await dialog.findByText("Tides"));
    const confirm = await dialog.findByText("Continue anyway");
    if (step === "trust") {
      await user.click(confirm);
      await dialog.findByRole("button", { name: "Trust" });
    }
    await reconnect();
    expect(dialog.queryByRole("searchbox")).toBeTruthy();
    await user.click(dialog.getByText("Tides"));
    expect(take).toHaveBeenLastCalledWith("new", false);
  },
);

test.each([true, false])(
  "reconnecting renews command line ids without losing filters or scroll, stable keys: %s",
  async (keys) => {
    const { source, user } = start();
    const reconnect = reconnectCli(source);
    const rows = (prefix: string) =>
      ok({
        missing: false,
        conversations: Array.from({ length: 80 }, (_, i) => ({
          ...tide,
          id: prefix + i,
          key: keys ? String(i) : undefined,
          title: "Tides " + i,
        })),
      });
    const refresh = deferred<void>();
    const list = vi
      .spyOn(source, "listCli")
      .mockResolvedValueOnce(rows("old"))
      .mockImplementation(async () => {
        await refresh.promise;
        return rows("new");
      });
    const take = vi.spyOn(source, "continueCli").mockResolvedValue(failed("Gone"));
    act(() => openCli(source, tide.folder));
    const dialog = within(await screen.findByRole("dialog"));
    await user.click(await dialog.findByText("Show more"));
    await user.type(dialog.getByRole("searchbox"), "tid");
    await user.click(dialog.getByRole("checkbox"));
    const scroller = dialog.getByText("Tides 70").closest("button")!.parentElement!;
    scroller.scrollTop = 300;
    if (keys) fireEvent.pointerOver(dialog.getByText("Tides 70"));
    await reconnect();
    expect(list).toHaveBeenCalledTimes(2);
    expect(dialog.getByText("Tides 70").closest("button")!.disabled).toBe(true);
    await act(async () => refresh.resolve());
    expect(dialog.getByRole<HTMLInputElement>("searchbox").value).toBe("tid");
    expect(dialog.getByRole("checkbox").getAttribute("aria-checked")).toBe("true");
    expect(dialog.getByText("Tides 70").closest("button")!.parentElement!.scrollTop).toBe(300);
    await act(async () => {
      fireEvent.click(dialog.getByText("Tides 70"));
    });
    expect(take).toHaveBeenCalledWith("new70", false);
  },
);

test("command line trust waits for a refreshed conversation id after reconnecting", async () => {
  const { source, user } = start();
  const reconnect = reconnectCli(source);
  const next = deferred<void>();
  const rows = (id: string) =>
    ok({ missing: false, conversations: [{ ...tide, key: "stable", id }] });
  vi.spyOn(source, "listCli")
    .mockResolvedValueOnce(rows("old"))
    .mockImplementation(async () => {
      await next.promise;
      return rows("new");
    });
  const take = vi
    .spyOn(source, "continueCli")
    .mockResolvedValueOnce(failed("Trust", errorCode.trustRequired))
    .mockResolvedValue(failed("Gone"));
  act(() => openCli(source));
  const dialog = within(await screen.findByRole("dialog"));
  await user.click(await dialog.findByText("Tides"));
  const trust = await dialog.findByRole<HTMLButtonElement>("button", { name: "Trust" });
  await reconnect();
  expect.soft(trust.disabled).toBe(true);
  expect
    .soft(dialog.getByRole<HTMLButtonElement>("button", { name: "Don't trust" }).disabled)
    .toBe(true);
  await act(async () => next.resolve());
  await user.click(trust);
  expect(take).toHaveBeenLastCalledWith("new", false);
});

test.each(["trust", "confirmation"])("a missing selection clears the %s prompt", async (step) => {
  const { source, user } = start();
  const reconnect = reconnectCli(source);
  vi.spyOn(source, "listCli")
    .mockResolvedValueOnce(
      ok({
        missing: false,
        conversations: [{ ...tide, key: "stable", active: step === "confirmation" }],
      }),
    )
    .mockResolvedValue(ok({ missing: false, conversations: [] }));
  vi.spyOn(source, "continueCli").mockResolvedValue(
    step === "trust"
      ? failed("Trust", errorCode.trustRequired)
      : failed("Still open", errorCode.conflict),
  );
  act(() => openCli(source));
  const dialog = within(await screen.findByRole("dialog"));
  await user.click(await dialog.findByText("Tides"));
  await dialog.findByText(step === "trust" ? "Trust" : "Continue anyway");
  await reconnect();
  expect(dialog.queryByText("This conversation is no longer available.")).toBeTruthy();
  expect(dialog.queryByText("No conversations found.")).toBeTruthy();
});

test("retry a failed refresh during trust without losing search or position", async () => {
  const { source, user } = start();
  const reconnect = reconnectCli(source);
  const rows = (prefix: string) =>
    ok({
      missing: false,
      conversations: Array.from({ length: 40 }, (_, i) => ({
        ...tide,
        key: String(i),
        title: "Tides " + i,
        id: prefix + i,
      })),
    });
  vi.spyOn(source, "listCli")
    .mockResolvedValueOnce(rows("old"))
    .mockResolvedValueOnce(failed("List failed."))
    .mockResolvedValue(rows("new"));
  const take = vi
    .spyOn(source, "continueCli")
    .mockResolvedValue(failed("Trust", errorCode.trustRequired));
  act(() => openCli(source));
  const dialog = within(await screen.findByRole("dialog"));
  await user.type(dialog.getByRole("searchbox"), "tid");
  const row = dialog.getByText("Tides 20");
  const list = row.closest("button")!.parentElement!;
  list.scrollTop = 300;
  fireEvent.scroll(list);
  await user.click(row);
  await dialog.findByText("Trust");
  await reconnect();
  expect(dialog.queryByText("List failed.")).toBeTruthy();
  await user.click(dialog.getByText("Try again"));
  expect(dialog.queryByText("List failed.")).toBeNull();
  expect(dialog.getByRole<HTMLInputElement>("searchbox").value).toBe("tid");
  const current = dialog.getByText("Tides 20");
  expect(current.closest("button")!.parentElement!.scrollTop).toBe(300);
  await user.click(current);
  expect(take).toHaveBeenLastCalledWith("new20", false);
});

describe("comparing models", () => {
  function setup(older = false) {
    const source = createMockSource(
      { projects: [project("p1")], sessions: [], bases: { p1: sampleBases() } },
      { ...quiet, agents: [agentWith("sample-ready", allCapabilities)] },
    );
    if (older)
      vi.spyOn(source, "getConnection").mockReturnValue({
        source: "server",
        live: true,
        machine: "test machine",
        tooOld: false,
        state: connectedState(1, undefined, []),
      });
    return { ...renderApp({ source }), source };
  }
  test("checks an uncertain start with the original key and leaves new words untouched", async () => {
    const { user, source } = setup();
    const compare = vi
      .spyOn(source, "startComparison")
      .mockResolvedValueOnce(failed("Connection lost"))
      .mockResolvedValueOnce(
        ok({
          results: [
            { state: "started", session: "first" },
            { state: "not-started", error: { code: "failed", message: "Model gone" } },
          ],
        }),
      );
    await listed();
    const popup = await openPicker(user);
    await user.click(popup.getByText("Compare models"));
    await user.click(popup.getByText("Sample small"));
    await user.click(popup.getByText("Done"));
    const draft = draftFor(newSessionKey, "local");
    act(() =>
      draft.update({
        chips: uploaded([{ id: "file", kind: "file", name: "notes", size: 5, mediaType: null }]),
      }),
    );
    expect(screen.getByText(/Remove attachments to compare/)).toBeTruthy();
    expect(send().getAttribute("aria-disabled")).toBe("true");
    await user.click(send());
    expect(compare).not.toHaveBeenCalled();
    act(() => draft.update({ chips: [] }));
    await user.type(field(), "Plan{Enter}");
    await screen.findByText("Check results");
    expect(draft.read().kept[0]?.text).toBe("Plan");
    await user.type(field(), "Other work");
    await user.click(screen.getByText("Check results"));
    await screen.findByText("1 of 2 sessions started");
    expect(screen.getByText("Model gone")).toBeTruthy();
    expect(compare.mock.calls[1]).toEqual(compare.mock.calls[0]);
    expect(field().value).toBe("Other work");
    expect(draft.read().kept[0]?.text).toBe("Plan");
  });
  test("counts pairs across agents and search and lets the fourth selection be changed", async () => {
    const source = createMockSource(
      { projects: [project("p1")], sessions: [], bases: { p1: sampleBases() } },
      {
        ...quiet,
        agents: [agentWith("left", allCapabilities), agentWith("right", allCapabilities)],
      },
    );
    vi.spyOn(source, "listModels").mockResolvedValue(ok(mockModels["sample-ready"]!));
    const { user } = renderApp({ source });
    await listed();
    const picker = await openPicker(user);
    await user.click(picker.getByText("Compare models"));
    await user.click(picker.getByText("Sample small"));
    await user.click(picker.getByRole("button", { name: "right" }));
    await user.click(picker.getByText("Sample large"));
    await user.click(picker.getByText("Sample small"));
    expect(picker.getByText(/Four is the limit/)).toBeTruthy();
    await user.type(picker.getByRole("searchbox"), "large");
    const large = picker.getByText("Sample large");
    expect(large.closest("button")?.getAttribute("aria-pressed")).toBe("true");
    await user.click(large);
    expect(picker.getByText("3 selected")).toBeTruthy();
    await user.click(picker.getByText("Done"));
    expect(pickerName()).toContain("left / Sample small");
    expect(pickerName()).toContain("right / Sample small");
  });
  test("the older server retains its ordinary picker", async () => {
    const { user } = setup(true);
    await listed();
    expect((await openPicker(user)).queryByText("Compare models")).toBeNull();
  });
  test("checks the current model, toggles with mouse and keyboard and restores the folder", async () => {
    const { user, source } = setup();
    const start = vi.spyOn(source, "startComparison").mockResolvedValue(
      ok({
        results: [
          { state: "started", session: "one" },
          { state: "not-sent", session: "two", error: { code: "failed", message: "Turn refused" } },
        ],
      }),
    );
    await listed();
    const popup = await openPicker(user);
    await user.click(popup.getByText("Compare models"));
    expect(popup.getByText("1 selected")).toBeTruthy();
    await user.click(popup.getByText("Sample small"));
    expect(popup.getByText("2 selected")).toBeTruthy();
    await user.keyboard(" ");
    expect(popup.getByText("1 selected")).toBeTruthy();
    await user.keyboard("{Enter}");
    await user.click(popup.getByText("Done"));
    expect(pickerName()).toContain("Sample small");
    expect(screen.getByText("New worktree for each model")).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "Folder or worktree" })).toBeNull();
    await user.type(field(), "Count");
    await user.click(screen.getByRole("button", { name: "Send options" }));
    await user.click(await screen.findByText("Send and start another"));
    await screen.findByText("2 of 2 sessions started");
    expect(start.mock.calls[0]?.[0]).toMatchObject({
      text: "Count",
      project: "p1",
      choices: [{ model: "sample-large" }, { model: "sample-small" }],
    });
    expect(field().value).toBe("");
    await user.type(field(), "Next");
    await user.click(screen.getByText("Use one model"));
    expect(screen.getByRole("combobox", { name: "Folder or worktree" }).textContent).toContain(
      "In the folder",
    );
    expect(screen.getByText("Turn refused")).toBeTruthy();
    await user.click(screen.getByText(/Recover message in/));
    expect(draftFor("two", "local").read().text).toBe("Count");
    expect(start).toHaveBeenCalledTimes(1);
  });
});
