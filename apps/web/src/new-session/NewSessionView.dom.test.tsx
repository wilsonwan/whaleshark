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
const agentPicker = () => screen.getByRole("combobox", { name: "Agent" });
const modePicker = () => screen.getByRole("combobox", { name: "Permission mode" });
const queryModePicker = () => screen.queryByRole("combobox", { name: "Permission mode" });
const sessionView = () => document.querySelector('[data-view="session"]');
const sidebarButton = (name: string) =>
  within(screen.getByRole("complementary", { name: "Sidebar" })).getByRole("button", { name });

async function listed() {
  await waitFor(() => expect(agentPicker().textContent).not.toContain("Loading"));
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
    await user.click(await within(dialog).findByRole("option", { name: /New session/ }));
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
    expect(screen.queryByRole("combobox", { name: "Agent" })).toBeNull();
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
  test("is labelled Agent and starts on the first ready agent", async () => {
    start({ agents: [agent("a", "missing"), agent("b"), agent("c")] });
    await listed();
    expect(agentPicker().textContent).toContain("Agent b");
  });

  test("keeps the agent chosen while it is ready, and falls back when it is not", async () => {
    const { user, source } = start({ sessions: [session("s1")] });
    await listed();
    await choose(user, agentPicker(), "Agent b");
    await leaveAndReturn();
    expect(agentPicker().textContent).toContain("Agent b");
    vi.spyOn(source, "listAgents").mockResolvedValue(ok([agent("a"), agent("b", "signed-out")]));
    await leaveAndReturn();
    await waitFor(() => expect(agentPicker().textContent).toContain("Agent a"));
  });

  test("lists an agent that is not ready as a disabled option with its message in its name", async () => {
    const { user } = start({
      agents: [agent("a"), agent("b", "signed-out", "Sign in to b, then try again.")],
    });
    await listed();
    await user.click(agentPicker());
    const option = await screen.findByRole("option", { name: /Sign in to b, then try again\./ });
    expect(option.getAttribute("aria-disabled")).toBe("true");
    expect(option.textContent).toContain("Agent b");
    await user.click(option);
    expect(agentPicker().textContent).toContain("Agent a");
  });

  test("counts a state the app does not know as not ready", async () => {
    start({ agents: [agent("a", "unknown", "Could not check a.")] });
    await listed();
    expect(agentPicker().textContent).toContain("No agent can run");
    expect(screen.getByText("Could not check a.")).toBeTruthy();
  });

  test("with no ready agent, says so, shows the first agent's message below the composer and disables Send", async () => {
    const { user } = start({
      agents: [agent("a", "missing", "Claude Code is not installed."), agent("b", "outdated")],
    });
    await listed();
    expect(agentPicker().textContent).toContain("No agent can run");
    expect(screen.getByText("Claude Code is not installed.")).toBeTruthy();
    expect(screen.queryByText("b cannot run")).toBeNull();
    await user.type(field(), "Hello");
    expect(send().disabled).toBe(true);
  });

  test("shows that it is loading while the list is on its way", async () => {
    const source = createMockSource({ projects: [project("p1")], sessions: [] });
    let reply: (outcome: Outcome<readonly Agent[]>) => void = () => {};
    vi.spyOn(source, "listAgents").mockReturnValue(new Promise((resolve) => (reply = resolve)));
    renderApp({ source });
    expect(agentPicker().textContent).toContain("Loading agents");
    expect(agentPicker().hasAttribute("data-disabled")).toBe(true);
    await act(async () => reply(ok([agent("a")])));
    expect(agentPicker().textContent).toContain("Agent a");
  });

  test("shows the failure's message with Try again, which lists again", async () => {
    const source = createMockSource({ projects: [project("p1")], sessions: [] }, quiet);
    const list = vi
      .spyOn(source, "listAgents")
      .mockResolvedValueOnce(failed("The server did not answer in time"))
      .mockResolvedValue(ok([agent("a")]));
    const { user } = renderApp({ source });
    expect(await screen.findByText("The server did not answer in time")).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "Agent" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(agentPicker().textContent).toContain("Agent a"));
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
    expect(await screen.findByRole("combobox", { name: "Agent" })).toBeTruthy();
    expect(agentPicker().textContent).toContain("Agent new");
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

  test("is labelled Permission mode, after the agent picker, and lists only the agent's modes in ladder order with who enforces them", async () => {
    const { user } = start({ agents: [agent("a", "ready", null, nearlyAll), agent("b")] });
    await listed();
    expect(
      agentPicker().compareDocumentPosition(modePicker()) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await user.click(modePicker());
    const options = await screen.findAllByRole("option");
    expect(options.map((option) => option.textContent)).toEqual([
      "Ask for everythingWhaleshark enforces this mode.",
      "Accept editsThe agent enforces this mode.",
      "Full accessWhaleshark enforces this mode.",
    ]);
  });

  test("starts on the default mode when the agent offers it", async () => {
    start({ settings: withDefault("auto") });
    await listed();
    expect(modePicker().textContent).toContain("Auto");
  });

  test("starts on the nearest mode below the default when the agent does not offer it", async () => {
    start({ settings: withDefault("auto"), agents: [agent("a", "ready", null, nearlyAll)] });
    await listed();
    expect(modePicker().textContent).toContain("Accept edits");
  });

  test("starts on full access when the source has no settings", async () => {
    start({ settings: null, agents: [agent("a", "ready", null, nearlyAll)] });
    await listed();
    expect(modePicker().textContent).toContain("Full access");
  });

  test("starts again by the rule when the agent changes, and keeps a choice while it does not", async () => {
    const { user } = start({
      settings: withDefault("auto"),
      agents: [agent("a"), agent("b", "ready", null, nearlyAll)],
    });
    await listed();
    await choose(user, modePicker(), /^Ask for everything/);
    expect(modePicker().textContent).toContain("Ask for everything");
    await choose(user, agentPicker(), "Agent b");
    expect(modePicker().textContent).toContain("Accept edits");
    await choose(user, agentPicker(), "Agent a");
    expect(modePicker().textContent).toContain("Auto");
  });

  test.each([null, []])(
    "is absent for an agent that offers %j, and the start sends no mode",
    async (modes) => {
      const { user, source } = start({ agents: [agent("a", "ready", null, modes)] });
      const starts = vi.spyOn(source, "startSession");
      await listed();
      expect(queryModePicker()).toBeNull();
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
    await choose(user, modePicker(), /^Accept edits/);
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
    expect(send().disabled).toBe(true);
    await user.type(field(), "   ");
    expect(send().disabled).toBe(true);
    await user.type(field(), "Hello");
    expect(send().disabled).toBe(false);
  });

  test("Enter starts the session with the trimmed text, in the chosen project with the chosen agent", async () => {
    const { user, source } = start();
    const starts = vi.spyOn(source, "startSession");
    await listed();
    await choose(user, projectPicker(), "beta");
    await choose(user, agentPicker(), "Agent b");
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
      within(screen.getByRole("region", { name: "Conversation" })).getByRole("article", {
        name: "You",
      }).textContent,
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
    expect(agentPicker().textContent).toContain("Sample agent");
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
