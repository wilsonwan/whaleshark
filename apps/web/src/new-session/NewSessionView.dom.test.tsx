import { openSettings } from "../shell/overlays";
import { act, screen, waitFor, within, fireEvent } from "@testing-library/react";
import { describe, expect, test, vi } from "vite-plus/test";
import {
  noCapabilities,
  type Agent,
  type AgentState,
  type MachineSettings,
  type StartOutcome,
  type Bases,
} from "../sessions/data";
import { showView, currentView, getHistory } from "../history/history";
import { permissionModes, type PermissionMode } from "../permissions/modes";
import { createMockSource, type MockOptions, sampleModels as mockModels } from "../sessions/mock";
import type { Project, Session } from "../sessions/model";
import { appFailures, failed, ok, type Outcome } from "../sessions/project-actions";
import { newSessionView, renderApp } from "../test/app";
import { agentWith, allCapabilities, openSession, startApp, deferred } from "../test/agents";
import {
  agentButton,
  chooseAgent,
  chooseMode,
  closePicker,
  effortSlider,
  modeButton,
  modelRows,
  openModes,
  openPicker,
  pickerName,
  chooseModel,
  effort,
  picker as agentPicker,
} from "../test/composer-picker";
import { goneText } from "./start";
import { project, session } from "../test/sessions";
import { chooseSpeechMachine } from "../dictation/place";
import { draftFor, uploaded } from "../composer/drafts";
import { createWorkspace } from "../machines/workspace";
import { sampleBases } from "../sessions/mock-worktrees";
import { machinesConnected } from "../test/connections";
import { newSessionKey } from "./memory";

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
}: {
  projects?: Project[];
  sessions?: Session[];
  agents?: Agent[];
  settings?: MachineSettings | null;
} = {}) {
  const source = createMockSource({ projects, sessions, settings }, { ...quiet, agents });
  return { ...renderApp({ source }), source };
}

type Rendered = ReturnType<typeof start>;

const field = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
const send = () => screen.getByRole<HTMLButtonElement>("button", { name: "Send" });
const projectPicker = () => screen.getByRole("combobox", { name: "Project" });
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

async function leaveAndReturn() {
  await show({ kind: "session", id: "s1" });
  await show({ kind: "new" });
  await listed();
}

describe("opening the New session view", () => {
  test("is what the app shows with no session open, with the start content, and Send once the message has text", async () => {
    const { user } = start();
    await listed();
    expect(newSessionView()).toBeTruthy();
    const main = screen.getByRole("main");
    expect(within(main).getAllByText("New session").length).toBeGreaterThan(0);
    expect(within(main).getByText("Whaleshark")).toBeTruthy();
    expect(within(main).getByText("Ctrl+N").closest("kbd")).toBeTruthy();
    expect(within(main).getByText("Ctrl+K").closest("kbd")).toBeTruthy();
    expect(field().placeholder).toBe("Describe a task or ask a question");
    await user.type(field(), "   {Enter}");
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(newSessionView()).toBeTruthy();
    await user.type(field(), "Hello");
    expect(send().disabled).toBe(false);
  });

  test("Whaleshark returns home and focuses the unsent draft", async () => {
    const { user } = start({ sessions: [session("s1")] });
    await user.type(field(), "Unsent");
    await show({ kind: "session", id: "s1" });
    await user.click(sidebarButton("Whaleshark"));
    expect(newSessionView()).toBeTruthy();
    expect(field().value).toBe("Unsent");
    await waitFor(() => expect(document.activeElement).toBe(field()));
  });

  test("the sidebar button and Ctrl+N show it with the composer focused, and Back returns to the session", async () => {
    const { user } = start({ sessions: [session("s1", { title: "Fix it" })] });
    await show({ kind: "session", id: "s1" });
    expect(newSessionView()).toBeNull();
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
  test("is labelled Project, starts on the first project and lists every project by name", async () => {
    const { user } = start();
    await listed();
    expect(projectPicker().textContent).toContain("alpha");
    await user.click(projectPicker());
    const options = await screen.findAllByRole("option");
    expect(options.map((option) => option.textContent)).toEqual(["alpha", "beta"]);
  });

  test("starts on the project of the last session opened", async () => {
    start({ sessions: [session("s1", { project: "p2" })] });
    await show({ kind: "session", id: "s1" });
    await show({ kind: "new" });
    await listed();
    expect(projectPicker().textContent).toContain("beta");
  });

  test("keeps the project chosen, with its new name after a rename, until it is gone", async () => {
    const { user, source } = start({ sessions: [session("s1", { project: "p2" })] });
    await listed();
    await choose(user, projectPicker(), "beta");
    await leaveAndReturn();
    expect(projectPicker().textContent).toContain("beta");
    act(() => source.put({ projects: [project("p2", "gamma")] }));
    expect(projectPicker().textContent).toContain("gamma");
    act(() => source.remove({ projects: ["p2"] }));
    expect(projectPicker().textContent).toContain("alpha");
  });

  test("with no projects, says to add one in place of the pickers, and the field stays", async () => {
    const { user, source } = start({ projects: [] });
    const main = screen.getByRole("main");
    expect(await within(main).findByText("Add a project to start a session")).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "Project" })).toBeNull();
    await user.type(field(), "Hello");
    expect(send().disabled).toBe(true);
    await user.click(within(main).getByRole("button", { name: "Add project" }));
    await screen.findByRole("dialog", { name: "Add project" });
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    act(() => source.put({ projects: [project("p1", "alpha")] }));
    expect(within(main).queryByText("Add a project to start a session")).toBeNull();
    expect(projectPicker().textContent).toContain("alpha");
  });
});

describe("the agent picker", () => {
  test("keeps the chosen agent when it signs out, and keeps it when it is no longer installed", async () => {
    const { user, source } = start({ sessions: [session("s1")] });
    await listed();
    await chooseAgent(user, "Agent b");
    await leaveAndReturn();
    expect(pickerName()).toContain("model, Agent b");
    const list = vi.spyOn(source, "listAgents");
    list.mockResolvedValue(ok([agent("a"), agent("b", "signed-out")]));
    await leaveAndReturn();
    expect(pickerName()).toContain("model, Agent b");
    list.mockResolvedValue(ok([agent("a"), agent("b", "missing", "b is not installed.")]));
    await leaveAndReturn();
    expect(pickerName()).toContain("model, Agent b");
    const dialog = await openPicker(user);
    expect(dialog.getByRole("note", { name: "Agent b problem" }).textContent).toContain(
      "b is not installed.",
    );
  });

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
    const row = await screen.findByRole("group", { name: "Agent b" });
    await waitFor(() =>
      expect(
        within(row).getByRole("button", { name: "Agent b settings and models" }).ariaExpanded,
      ).toBe("true"),
    );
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

  test("lists only the agent's modes in ladder order with who enforces them", async () => {
    const { user } = start({ agents: [agent("a", "ready", null, nearlyAll), agent("b")] });
    await listed();
    expect((await openModes(user)).map((mode) => mode.textContent)).toEqual([
      "Ask for everythingWhaleshark enforces this mode.",
      "Accept editsThe agent enforces this mode.",
      "Full accessWhaleshark enforces this mode.",
    ]);
  });

  test("starts again by the rule when the agent changes, and keeps a choice while it does not", async () => {
    const { user } = start({
      settings: withDefault("auto"),
      agents: [agent("a"), agent("b", "ready", null, nearlyAll)],
    });
    await listed();
    await chooseMode(user, "Ask for everything");
    expect(modeButton()!.title).toBe("Ask for everything");
    await chooseAgent(user, "Agent b");
    expect(modeButton()!.title).toBe("Accept edits");
    await chooseAgent(user, "Agent a");
    expect(modeButton()!.title).toBe("Auto");
  });
});

describe("sending", () => {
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
      mode: "accept-edits",
      model: null,
      thinkingLevel: null,
    });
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
    expect(field().placeholder).toBe("Send a message");
    expect(
      within(screen.getByRole("region", { name: "Conversation" })).getByRole("article", {
        name: "You",
      }).textContent,
    ).toContain("Do it");
    expect(added.project).toBe("p1");
    await user.click(screen.getByRole("button", { name: "Go back" }));
    expect(field().value).toBe("");
  });

  test("keeps the text, disables Send and says it is starting while the start is on its way", async () => {
    const { user, source } = start();
    let finish: (outcome: StartOutcome) => void = () => {};
    const starts = vi
      .spyOn(source, "startSession")
      .mockReturnValue(new Promise((resolve) => (finish = resolve)));
    await listed();
    await user.type(field(), "Slow one");
    await user.click(send());
    expect(field().value).toBe("Slow one");
    expect(field().readOnly).toBe(true);
    expect(send().disabled).toBe(true);
    expect(screen.getByRole("status").textContent).toBe("Starting the session");
    await user.keyboard("{Enter}{Enter}");
    await user.click(send());
    expect(starts).toHaveBeenCalledOnce();
    await act(async () => finish({ outcome: "not-started", failure: { message: "No" } }));
    expect(screen.getByRole("status").textContent).toBe("");
  });

  test("shows nothing of the session before the source lists it", async () => {
    const { user, source } = start();
    vi.spyOn(source, "startSession").mockResolvedValue({ outcome: "started", session: "late" });
    await listed();
    await user.type(field(), "Hello");
    await user.click(send());
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe("Starting the session"),
    );
    expect(field().value).toBe("Hello");
    expect(send().disabled).toBe(true);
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
    expect(newSessionView()).toBeTruthy();
    expect(field().value).toBe("Please");
    await waitFor(() => expect(list).toHaveBeenCalledOnce());
    await listed();
    await user.type(field(), "!");
    expect(screen.queryByText("Claude Code is not installed.")).toBeNull();
  });

  test("a start that created the session but did not send opens it with the text and the failure", async () => {
    const { user, source } = start();
    vi.spyOn(source, "startSession").mockImplementation(async () => {
      source.put({ sessions: [session("made", { title: "", project: "p1" })] });
      return {
        outcome: "not-sent",
        session: "made",
        failure: { message: appFailures.connection_lost },
      };
    });
    await listed();
    await user.type(field(), "Keep me");
    await user.click(send());
    await waitFor(() => expect(sessionView()).toBeTruthy());
    expect(field().value).toBe("Keep me");
    const line = screen.getByText(appFailures.connection_lost);
    expect(line.closest("[aria-live]")!.getAttribute("aria-live")).toBe("polite");
    await waitFor(() => expect(document.activeElement).toBe(field()));
    await user.click(screen.getByRole("button", { name: "Go back" }));
    expect(field().value).toBe("");
  });
});

test("a start waiting for its session ends with the failure line, the text kept, when the session is no longer on the server", async () => {
  const { user, source } = start({ agents: [agent("a", "ready", null, null)] });
  vi.spyOn(source, "startSession").mockResolvedValue({ outcome: "started", session: "late" });
  await listed();
  await user.type(field(), "Hello");
  await user.click(send());
  await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Starting the session"));
  act(() => source.remove({ sessions: ["late"] }));
  const line = await screen.findByText(goneText);
  expect(line.closest("[aria-live]")).toBeTruthy();
  expect(newSessionView()).toBeTruthy();
  expect(field().value).toBe("Hello");
  expect(screen.getByRole("status").textContent).toBe("");
  expect(send().disabled).toBe(false);
});

describe("the agent list of a source", () => {
  test("says an agent offers nothing until a listing says so", async () => {
    const { user, source } = startApp({
      sessions: [session("a", { state: "done" })],
      agents: [agentWith("sample-ready", allCapabilities)],
    });
    source.listAgents.mockReturnValue(new Promise(() => {}));
    await openSession();
    await screen.findByRole("textbox", { name: "Message" });
    await openPicker(user);
    expect(modelRows()).toEqual([]);
    expect(effortSlider()).toBeNull();
    expect(screen.queryByRole("button", { name: /^Context: / })).toBeNull();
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
      await openPicker(user);
      effortSlider()!.focus();
      await user.keyboard("{End}");
      expect(effort()).toBe(name);
      await closePicker(user);
    }
    async function expectChoices(choices: { mode: string; model: string; effort: string | null }) {
      const dialog = await openPicker(user);
      expect(modeButton()!.title).toBe(choices.mode);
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
      workspace,
      here,
      there,
      user,
      choose,
      remote: () => choose("Connection", /^build-linux/),
      local: () => choose("Connection", /^workstation/),
    };
  }

  test("the remembered project selects a machine until a person chooses one, then each keeps its own project and agent options", async () => {
    const { local, remote, choose } = await sample();
    act(() => showView({ kind: "session", id: build + "/s01" }));
    act(() => showView({ kind: "new" }));
    expect(picker("Connection").textContent).toBe("build-linux");
    expect(picker("Project").textContent).toContain("whaleshark");
    await choose("Project", /^api-gateway/);
    await local();
    await choose("Project", /^whaleshark/);
    write("local only");
    act(() => showView({ kind: "session", id: build + "/s02" }));
    act(() => showView({ kind: "new" }));
    expect(picker("Connection").textContent).toContain("workstation");
    expect(message().value).toBe("local only");
    await remote();
    expect(picker("Project").textContent).toContain("api-gateway");
  });

  test("model, permission and base choices are restored only when still offered on that machine", async () => {
    const { local, remote, choose, there, user, chooseEffort, expectChoices } = await sample();
    await remote();
    await chooseMode(user, "Ask for everything");
    await chooseModel(user, /^Sample large/);
    await chooseEffort("High");
    fireEvent.click(screen.getByRole("checkbox", { name: "Worktree" }));
    await choose("Base", /^release$/);
    write("remote only");
    await local();
    expect(message().value).toBe("");
    await expectChoices({ mode: "Ask for everything", model: "Sample large", effort: "High" });
    expect(screen.getByRole("checkbox", { name: "Worktree" }).getAttribute("aria-checked")).toBe(
      "false",
    );
    await remote();
    await expectChoices({ mode: "Ask for everything", model: "Sample large", effort: "High" });
    expect(picker("Base").textContent).toBe("release");
    expect(message().value).toBe("remote only");
    await local();
    vi.spyOn(there, "listModels").mockResolvedValue(ok([]));
    const next = sampleBases();
    next.local = [];
    vi.spyOn(there, "listBases").mockResolvedValue(ok(next));
    await remote();
    await waitFor(() => expect(pickerName()).toBe("Agent and model, Sample agent Sample agent"));
    await openPicker(user);
    expect(modelRows().map((row) => row.text)).toEqual(["Agent's default"]);
    expect(effortSlider()).toBeNull();
    await closePicker(user);
    expect(picker("Base").textContent).toBe("origin/main");
  });

  test("a picked model, level and permission mode go along to another connection that has them, and a line says when one does not", async () => {
    const { local, remote, there, user, chooseEffort, expectChoices } = await sample();
    await local();
    await chooseModel(user, /^Sample large/);
    await chooseEffort("High");
    await chooseMode(user, "Ask for everything");
    await remote();
    await expectChoices({ mode: "Ask for everything", model: "Sample large", effort: "High" });
    expect(screen.queryByText(/is not on|is not offered/)).toBeNull();
    await local();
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
        "Sample large is not on build-linux; using Sample agent. Ask for everything is not offered by Sample agent on build-linux; using Accept edits.",
      ),
    ).toBeTruthy();
    await chooseModel(user, /^Sample small/);
    expect(screen.queryByText(/is not on build-linux/)).toBeNull();
  });

  test("audio and text stay on the selected machine when dictation is interrupted by a switch", async () => {
    chooseSpeechMachine(build);
    const { workspace, user, remote, local } = await sample();
    const here = vi.spyOn(workspace.tools.get("local")!.dictation, "begin");
    const voice = workspace.tools.get(build)!.dictation;
    const begin = vi.spyOn(voice, "begin"),
      cancel = vi.spyOn(voice, "cancel");
    await remote();
    write("before");
    await user.click(screen.getByRole("button", { name: "Dictate" }));
    await waitFor(() => expect(begin).toHaveBeenCalledOnce());
    expect(begin.mock.calls[0]?.[1]).toEqual({
      agent: "sample-ready",
      project: picker("Project").textContent!.split(" · ")[0],
      engine: "local",
    });
    expect(send().disabled).toBe(true);
    await local();
    await waitFor(() => expect(cancel).toHaveBeenCalledOnce());
    expect(message().value).toBe("");
    expect(here).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Dictate" }).getAttribute("aria-pressed")).toBe(
      "false",
    );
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
    const project = picker("Project").textContent!.split(" · ")[0];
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
  const checkbox = (name = "Worktree") => screen.getByRole("checkbox", { name });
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
    expect(checkbox().getAttribute("aria-checked")).toBe("true");
    expect(picker().textContent).toContain("elsewhere/old");
    expect(screen.queryByRole("checkbox", { name: "Fetch first" })).toBeNull();
    picker("Project").focus();
    for (const element of [checkbox(), picker()]) {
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
    await user.click(picker("Project"));
    await user.click(await screen.findByRole("option", { name: "p2" }));
    await waitFor(() => expect(checkbox().getAttribute("aria-checked")).toBe("false"));
  });
  test("loading blocks Send and late bases cannot change a different project", async () => {
    const source = setup();
    let answer!: (value: Outcome<Bases>) => void;
    vi.spyOn(source, "listBases").mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    const { user } = renderApp({ source });
    await user.type(message(), "hello{Enter}");
    expect(send().disabled).toBe(true);
    expect(screen.getByText(/Loading worktree/)).toBeTruthy();
    await user.click(picker("Project"));
    await user.click(await screen.findByRole("option", { name: "p2" }));
    await waitFor(() => expect(send().disabled).toBe(false));
    await act(async () => answer(ok(enabled())));
    expect(checkbox().getAttribute("aria-checked")).toBe("false");
  });
  test("a failure explains the disabled choice and can be retried", async () => {
    const source = setup();
    vi.spyOn(source, "listBases").mockResolvedValueOnce(failed("No Git", "not_a_repository"));
    const { user } = renderApp({ source });
    expect(
      (await screen.findByText("This project's folder is not in a Git repository")).tabIndex,
    ).toBe(0);
    expect(checkbox().hasAttribute("data-disabled")).toBe(true);
    await user.type(message(), "plain");
    expect(send().disabled).toBe(false);
    await user.click(screen.getByText("Try again"));
    await user.click(checkbox());
    expect(picker()).toBeTruthy();
  });
  test("detached Current, and branch errors return to the message", async () => {
    const bases = enabled();
    bases.current = { branch: null, commit: "abcdef0" };
    bases.default = { kind: "current" };
    const source = setup(bases);
    const { user } = renderApp({ source });
    await user.type(message(), "hello");
    expect(picker().textContent).toContain("Detached at abcdef0");
    const start = vi.spyOn(source, "startSession");
    for (const code of ["invalid_branch", "branch_exists"]) {
      start.mockResolvedValueOnce({ outcome: "not-started", failure: { code, message: code } });
      await user.click(send());
      expect(await screen.findByText(code)).toBeTruthy();
      expect(document.activeElement).toBe(message());
    }
  });
  test("nothing can be chosen during a start, and changing permission mode and back drops the retry", async () => {
    const source = setup(enabled());
    const starting = deferred<StartOutcome>();
    const start = vi.spyOn(source, "startSession").mockReturnValueOnce(starting.promise);
    const { user } = renderApp({ source });
    await user.type(message(), "hello");
    await user.click(send());
    expect(start.mock.calls[0]?.[0]).toMatchObject({
      mode: "full-access",
      worktree: { base: { kind: "remote", fetch: true } },
    });
    expect(agentPicker().disabled).toBe(true);
    for (const control of [picker("Project"), picker(), checkbox()])
      expect(control.hasAttribute("data-disabled")).toBe(true);
    await act(async () =>
      starting.resolve({
        outcome: "not-started",
        failure: { code: "fetch_failed", message: "Sign in first" },
      }),
    );
    expect(await screen.findByText("Sign in first")).toBeTruthy();
    expect(screen.getByText("Start without fetching")).toBeTruthy();
    await chooseMode(user, "Ask for everything");
    expect(screen.queryByText("Start without fetching")).toBeNull();
    await chooseMode(user, "Full access");
    await closePicker(user);
    expect(screen.queryByText("Start without fetching")).toBeNull();
  });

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

  test("a base reveals hidden characters while sending the original name", async () => {
    const bases = enabled();
    const name = "my\u200bbranch";
    bases.local = [...bases.local, { branch: name }];
    const source = setup(bases);
    const start = vi
      .spyOn(source, "startSession")
      .mockResolvedValue({ outcome: "not-started", failure: { message: "Refused" } });
    const { user } = renderApp({ source });
    await user.type(message(), "hello");
    await user.click(picker());
    const option = await screen.findByRole("option", { name: "my[U+200B]branch" });
    expect(option.querySelector('[data-hidden-character="U+200B"]')).toBeTruthy();
    await user.click(option);
    expect(picker().querySelector('[data-hidden-character="U+200B"]')).toBeTruthy();
    await user.click(send());
    expect(start.mock.calls[0]?.[0].worktree).toEqual({ base: { kind: "local", branch: name } });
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
    const toggle = await screen.findByRole("switch", { name: "Fetch before creating a worktree" });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    await user.click(toggle);
    await user.keyboard("{Escape}");
    await user.type(message(), "hello{Enter}");
    expect(start.mock.calls[0]?.[0].worktree).toEqual({
      base: { ...bases.default, fetch: false },
    });
  });
});
