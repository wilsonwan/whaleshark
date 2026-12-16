import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, test, vi } from "vite-plus/test";
import { noCapabilities } from "../sessions/data";
import { App } from "../App";
import { getDraft } from "../composer/drafts";
import { showView } from "../history/history";
import { permissionModes, type PermissionMode } from "../permissions/modes";
import type { Agent, AgentState, MachineSettings, StartOutcome } from "../sessions/data";
import { createMockSource, type MockOptions } from "../sessions/mock";
import type { Project, Session } from "../sessions/model";
import { appFailures, failed, ok, type Outcome } from "../sessions/project-actions";
import { createServerSource } from "../sessions/server-source";
import { getOverlays } from "../shell/overlays";
import { newSessionView, renderApp } from "../test/app";
import { connectedState, fakeServer, onLocal } from "../test/server";
import {
  agentButton,
  chooseAgent,
  chooseMode,
  closePicker,
  modeButton,
  openModes,
  openPicker,
  pickerName,
} from "../test/composer-picker";
import { project, session } from "../test/sessions";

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
  test("shows Send once the empty composer has a message", async () => {
    const { user } = start();
    await listed();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    await user.type(field(), "Hello");
    expect(send()).toBeTruthy();
  });

  test("is what the app shows with no session open, with the start content and the composer", async () => {
    start();
    await listed();
    expect(newSessionView()).toBeTruthy();
    const main = screen.getByRole("main");
    expect(within(main).getAllByText("New session").length).toBeGreaterThan(0);
    expect(within(main).getByText("Whaleshark")).toBeTruthy();
    expect(within(main).getByText("Ctrl+N").closest("kbd")).toBeTruthy();
    expect(within(main).getByText("Ctrl+K").closest("kbd")).toBeTruthy();
    expect(field().placeholder).toBe("Describe a task or ask a question");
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

  test("the sidebar button shows it from a session and focuses the composer", async () => {
    const { user } = start({ sessions: [session("s1")] });
    await show({ kind: "session", id: "s1" });
    expect(newSessionView()).toBeNull();
    await user.click(sidebarButton("New session"));
    expect(newSessionView()).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(field()));
  });

  test("the sidebar button's tooltip names the shortcut", async () => {
    const { user } = start();
    await user.hover(sidebarButton("New session"));
    const tooltip = await screen.findByText("Ctrl+N", { selector: ".floating-layer kbd" });
    expect(tooltip.closest(".floating-layer")!.textContent).toBe("New sessionCtrl+N");
  });

  test("Ctrl+N shows it with the composer focused, and Back returns to the session", async () => {
    const { user } = start({ sessions: [session("s1", { title: "Fix it" })] });
    await show({ kind: "session", id: "s1" });
    await user.keyboard("{Control>}n{/Control}");
    expect(newSessionView()).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(field()));
    await user.click(screen.getByRole("button", { name: "Go back" }));
    expect(newSessionView()).toBeNull();
    expect(within(screen.getByRole("main")).getByText("Fix it")).toBeTruthy();
  });

  test("the command palette's New session command shows it and leaves the composer focused", async () => {
    const { user } = start({ sessions: [session("s1")] });
    await show({ kind: "session", id: "s1" });
    sidebarButton("Settings").focus();
    await user.keyboard("{Control>}k{/Control}");
    const dialog = await screen.findByRole("dialog", { name: "Command palette" });
    await user.type(within(dialog).getByRole("combobox"), "new session");
    await user.click(await within(dialog).findByRole("option", { name: /^New session(?! in)/ }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(newSessionView()).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(field()));
  });

  test("what was typed is still there after leaving and coming back", async () => {
    const { user } = start({ sessions: [session("s1")] });
    await listed();
    await user.click(field());
    await user.keyboard("Half a thought");
    await leaveAndReturn();
    expect(field().value).toBe("Half a thought");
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

  test("keeps the project chosen, and keeps it with its new name after a rename", async () => {
    const { user, source } = start({ sessions: [session("s1", { project: "p2" })] });
    await listed();
    await choose(user, projectPicker(), "beta");
    await leaveAndReturn();
    expect(projectPicker().textContent).toContain("beta");
    act(() => source.put({ projects: [project("p2", "gamma")] }));
    expect(projectPicker().textContent).toContain("gamma");
  });

  test("falls back to the first project when the remembered one is gone", async () => {
    const { user, source } = start();
    await listed();
    await choose(user, projectPicker(), "beta");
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
    expect(getOverlays().addProject).toBe("elsewhere");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    act(() => source.put({ projects: [project("p1", "alpha")] }));
    expect(within(main).queryByText("Add a project to start a session")).toBeNull();
    expect(projectPicker().textContent).toContain("alpha");
  });
});

describe("the agent picker", () => {
  test("starts on the first ready agent", async () => {
    start({ agents: [agent("a", "missing"), agent("b"), agent("c")] });
    await listed();
    expect(pickerName()).toContain("Agent b");
  });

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

  test("leaves out an agent that is not installed and is not in use", async () => {
    const { user } = start({
      agents: [agent("a", "missing", "a is not installed."), agent("b"), agent("c", "outdated")],
    });
    await listed();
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
    expect(badge?.parentElement?.children).toHaveLength(2);
    expect(agentButton("Agent a").querySelector('[aria-label="Signed out"]')).toBeNull();
    await user.click(button);
    expect(pickerName()).toContain("model, Agent b");
    const note = screen.getByRole("note", { name: "Agent b problem" });
    expect(note.textContent).toContain("Sign in to b, then try again.\nMore detail.");
    expect(within(note).getByRole("button", { name: "Try again" })).toBeTruthy();
    await user.click(within(note).getByRole("button", { name: "Open in Settings" }));
    expect(getOverlays().settings).toBe("agents");
    const row = await screen.findByRole("group", { name: "Agent b" });
    await waitFor(() =>
      expect(
        within(row).getByRole("button", { name: "Agent b settings and models" }).ariaExpanded,
      ).toBe("true"),
    );
  });

  test("says why an agent cannot run once, with Try again checking the agent and its models again", async () => {
    const reason = "Sign in to b, then try again.";
    const { user, source } = start({
      agents: [
        agent("a"),
        { ...agent("b", "signed-out", reason), capabilities: { ...noCapabilities, models: true } },
      ],
    });
    const models = vi.spyOn(source, "listModels").mockResolvedValue(failed(reason));
    await listed();
    await chooseAgent(user, "Agent b");
    const dialog = await openPicker(user);
    await waitFor(() => expect(models).toHaveBeenCalled());
    expect(dialog.getAllByText(reason)).toHaveLength(1);
    const lists = vi.spyOn(source, "listAgents");
    const asked = models.mock.calls.length;
    await user.click(
      within(dialog.getByRole("note", { name: "Agent b problem" })).getByRole("button", {
        name: "Try again",
      }),
    );
    await waitFor(() => expect(models.mock.calls.length).toBeGreaterThan(asked));
    expect(lists).toHaveBeenCalled();
  });

  test("shows no agent notice or setup button by the composer, and does not block Send", async () => {
    const { user } = start({
      agents: [agent("a", "missing", "Claude Code is not installed."), agent("b", "signed-out")],
    });
    await listed();
    expect(pickerName()).toContain("model, Agent b");
    expect(screen.queryByText("Claude Code is not installed.")).toBeNull();
    expect(screen.queryByText("b cannot run")).toBeNull();
    expect(screen.queryByRole("button", { name: /Install|Sign in|Update|Check/ })).toBeNull();
    await user.type(field(), "Hello");
    expect(send().disabled).toBe(false);
  });

  test("counts a state the app does not know as not ready, and still picks it", async () => {
    const { user } = start({ agents: [agent("a", "unknown", "Could not check a.")] });
    await listed();
    expect(pickerName()).toContain("model, Agent a");
    expect(screen.queryByText("Could not check a.")).toBeNull();
    await openPicker(user);
    expect(screen.getByRole("note", { name: "Agent a problem" }).textContent).toContain(
      "Could not check a.",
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

  test("is listed each time the view is shown", async () => {
    const { source } = start({ sessions: [session("s1")] });
    const list = vi.spyOn(source, "listAgents");
    await listed();
    await leaveAndReturn();
    const first = list.mock.calls.length;
    expect(first).toBeGreaterThan(0);
    await leaveAndReturn();
    expect(list.mock.calls.length).toBeGreaterThan(first);
  });

  test("is listed again when the app connects, and the reply to an older listing is ignored", async () => {
    const fake = fakeServer({ state: "not-running", connectedBefore: false, ...onLocal });
    const source = createServerSource(fake.server);
    renderApp({ source });
    await waitFor(() => expect(fake.waiting()).toEqual(["agents.list"]));
    act(() => fake.setState(connectedState(1)));
    await waitFor(() => expect(fake.waiting()).toContain("directory.subscribe"));
    await waitFor(() => expect(fake.waiting().filter((m) => m === "agents.list")).toHaveLength(2));
    const [older, newer] = fake.requests.filter((request) => request.method === "agents.list");
    const reply = (request: typeof older, agents: Agent[]) =>
      act(() =>
        request!.resolve({
          outcome: "result",
          connection: 1,
          result: { agents: agents.map(({ capabilities: _none, ...listed }) => listed) },
        }),
      );
    reply(newer, [agent("new")]);
    reply(older, [agent("old")]);
    act(() =>
      fake.subscribed(1, {
        epoch: "e",
        seq: 1,
        reset: true,
        entities: [{ kind: "project", id: "p1", seq: 1, data: { name: "alpha", path: "/a" } }],
      }),
    );
    await waitFor(() => expect(pickerName()).toContain("Agent new"));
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

  test("starts on the default mode when the agent offers it", async () => {
    const { user } = start({ settings: withDefault("auto") });
    await listed();
    await openPicker(user);
    expect(modeButton()!.title).toBe("Auto");
  });

  test("starts on the nearest mode below the default when the agent does not offer it", async () => {
    const { user } = start({
      settings: withDefault("auto"),
      agents: [agent("a", "ready", null, nearlyAll)],
    });
    await listed();
    await openPicker(user);
    expect(modeButton()!.title).toBe("Accept edits");
  });

  test("starts on full access when the source has no settings", async () => {
    const { user } = start({ settings: null, agents: [agent("a", "ready", null, nearlyAll)] });
    await listed();
    await openPicker(user);
    expect(modeButton()!.title).toBe("Full access");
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

  test.each([null, []])(
    "is absent for an agent that offers %j, and the start sends no mode",
    async (modes) => {
      const { user, source } = start({ agents: [agent("a", "ready", null, modes)] });
      const starts = vi.spyOn(source, "startSession");
      await listed();
      await openPicker(user);
      expect(modeButton()).toBeNull();
      await closePicker(user);
      await user.type(field(), "Go{Enter}");
      expect(starts).toHaveBeenCalledWith({
        project: "p1",
        agent: "a",
        text: "Go",
        mode: null,
        model: null,
        thinkingLevel: null,
      });
    },
  );

  test("sends the mode chosen", async () => {
    const { user, source } = start();
    const starts = vi.spyOn(source, "startSession");
    await listed();
    await chooseMode(user, "Accept edits");
    await closePicker(user);
    await user.type(field(), "Go{Enter}");
    expect(starts).toHaveBeenCalledWith({
      project: "p1",
      agent: "a",
      text: "Go",
      mode: "accept-edits",
      model: null,
      thinkingLevel: null,
    });
  });
});

describe("sending", () => {
  test("is possible only with text, a project and a ready agent, and no start on its way", async () => {
    const { user } = start();
    await listed();
    await user.type(field(), "   {Enter}");
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(newSessionView()).toBeTruthy();
    await user.type(field(), "Hello");
    expect(send().disabled).toBe(false);
  });

  test("Enter starts the session with the trimmed text, in the chosen project with the chosen agent", async () => {
    const { user, source } = start();
    const starts = vi.spyOn(source, "startSession");
    await listed();
    await choose(user, projectPicker(), "beta");
    await chooseAgent(user, "Agent b");
    await closePicker(user);
    await user.type(field(), "  Add a test{Shift>}{Enter}{/Shift}now ");
    expect(field().value).toBe("  Add a test\nnow ");
    await user.keyboard("{Enter}");
    expect(starts).toHaveBeenCalledOnce();
    expect(starts).toHaveBeenCalledWith({
      project: "p2",
      agent: "b",
      text: "Add a test\nnow",
      mode: "full-access",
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
      within(screen.getByRole("region", { name: "Conversation" }))
        .getByRole("article", {
          name: "You",
        })
        .querySelector("[data-quote-body]")!.textContent,
    ).toBe("Do it");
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

  test("two quick sends start one session", async () => {
    const { user, source } = start();
    const startSession = source.startSession;
    let answer = () => {};
    const answered = new Promise<void>((resolve) => (answer = resolve));
    const starts = vi.spyOn(source, "startSession").mockImplementation(async (request) => {
      await answered;
      return startSession(request);
    });
    await listed();
    await user.type(field(), "Once");
    await user.keyboard("{Enter}{Enter}");
    expect(starts).toHaveBeenCalledOnce();
    answer();
    await waitFor(() => expect(sessionView()).toBeTruthy());
    expect(source.getState()!.sessions).toHaveLength(1);
  });

  test("leaving and coming back during a start cannot start a second session", async () => {
    const { user, source } = start({ sessions: [session("s1")] });
    const starts = vi
      .spyOn(source, "startSession")
      .mockReturnValue(new Promise<StartOutcome>(() => {}));
    await listed();
    await user.type(field(), "Wait");
    await user.click(send());
    await leaveAndReturn();
    expect(field().value).toBe("Wait");
    expect(send().disabled).toBe(true);
    await user.keyboard("{Enter}");
    expect(starts).toHaveBeenCalledOnce();
    expect(screen.getByRole("status").textContent).toBe("Starting the session");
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

  test("does not take the user back from another view when the session is listed", async () => {
    const { user, source } = start({ sessions: [session("s1", { title: "Elsewhere" })] });
    let finish: (outcome: StartOutcome) => void = () => {};
    vi.spyOn(source, "startSession").mockReturnValue(new Promise((resolve) => (finish = resolve)));
    await listed();
    await user.type(field(), "Hello");
    await user.click(send());
    await show({ kind: "session", id: "s1" });
    act(() => source.put({ sessions: [session("late")] }));
    await act(async () => finish({ outcome: "started", session: "late" }));
    expect(within(screen.getByRole("main")).getByText("Elsewhere")).toBeTruthy();
    expect(newSessionView()).toBeNull();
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
    expect(getDraft("made")).toBe("Keep me");
    const line = screen.getByText(appFailures.connection_lost);
    expect(line.closest("[aria-live]")!.getAttribute("aria-live")).toBe("polite");
    await waitFor(() => expect(document.activeElement).toBe(field()));
    await user.click(screen.getByRole("button", { name: "Go back" }));
    expect(field().value).toBe("");
  });

  test("a session created but not sent and not yet listed keeps the text and shows the failure until it is listed", async () => {
    const { user, source } = start();
    vi.spyOn(source, "startSession").mockResolvedValue({
      outcome: "not-sent",
      session: "late",
      failure: { message: appFailures.connection_lost },
    });
    await listed();
    await user.type(field(), "Keep me");
    await user.click(send());
    const line = await screen.findByText(appFailures.connection_lost);
    expect(line.closest("[aria-live]")!.getAttribute("aria-live")).toBe("polite");
    expect(newSessionView()).toBeTruthy();
    expect(field().value).toBe("Keep me");
    expect(screen.getByRole("status").textContent).toBe("Starting the session");
    act(() => source.put({ sessions: [session("late", { title: "Late one" })] }));
    await waitFor(() => expect(sessionView()).toBeTruthy());
    expect(field().value).toBe("Keep me");
    expect(screen.getByText(appFailures.connection_lost)).toBeTruthy();
  });

  test("replacing the source ends the wait for the session, and the view can send again", async () => {
    const { user, source, git, rerender } = start();
    vi.spyOn(source, "startSession").mockResolvedValue({ outcome: "started", session: "late" });
    const subscribe = source.subscribe;
    const stops: Array<ReturnType<typeof vi.fn>> = [];
    vi.spyOn(source, "subscribe").mockImplementation((listener) => {
      const stop = vi.fn(subscribe(listener));
      stops.push(stop);
      return stop;
    });
    await listed();
    await user.type(field(), "Hello");
    await user.click(send());
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe("Starting the session"),
    );
    const waits = stops.length;
    const other = createMockSource({ projects: [project("p1", "alpha")], sessions: [] }, quiet);
    rerender(<App desktop={{}} source={other} git={git} />);
    await listed();
    expect(stops.slice(0, waits).every((stop) => stop.mock.calls.length > 0)).toBe(true);
    expect(screen.getByRole("status").textContent).toBe("");
    expect(field().value).toBe("Hello");
    expect(send().disabled).toBe(false);
  });

  test("starting from the sample agents in a plain browser makes a session that replies", async () => {
    const source = createMockSource({ projects: [project("p1", "alpha")], sessions: [] });
    const { user } = renderApp({ source });
    await listed();
    expect(pickerName()).toContain("Sample agent");
    await user.type(field(), "hello");
    await user.click(send());
    await waitFor(() => expect(sessionView()).toBeTruthy());
    await waitFor(
      () =>
        expect(
          within(screen.getByRole("region", { name: "Conversation" })).getByRole("article", {
            name: "Mock agent",
          }),
        ).toBeTruthy(),
      { timeout: 5000 },
    );
  });
});
