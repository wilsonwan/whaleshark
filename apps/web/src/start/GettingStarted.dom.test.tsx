import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { settingsEntityId, type Entity } from "@whaleshark/protocol";
import { beforeEach, expect, test, vi } from "vite-plus/test";
import type { DesktopLinux, LinuxState } from "../desktop";
import { guideLink } from "../help";
import { currentView, getHistory, showView } from "../history";
import { readSavedSetting, writeSavedSetting } from "../saved-settings";
import { listAgents } from "../new-session";
import type { DesktopNotifications } from "../desktop";
import { createMockSource } from "../sessions/mock";
import { createServerSource } from "../sessions/server-source";
import { createMockGitSource, renderApp, sampleSettings } from "../test/app";
import { fakeMachines, forgeId, localSummary, sshSummary } from "../test/machines";
import { sampleSetup } from "../test/agents";
import {
  agent,
  connectedState,
  fakeServer,
  flush,
  liveSource,
  onLocal,
  result,
  type FakeServer,
} from "../test/server";
import { project } from "../test/sessions";
import { closeSettings, openSettings } from "../shell";
import { treeWith, windowsTreeWith } from "../test/folders";
import type { SessionSource } from "../sessions";
import { gettingStartedDone } from "./progress";

beforeEach(() => localStorage.clear());

const projectEntity = (id: string, name: string, seq = 2): Entity =>
  ({ kind: "project", id, seq, data: { name, path: `/code/${id}` } }) as Entity;
const modes = [{ mode: "ask" }, { mode: "full-access" }];
const readyAgent = (id: string, name: string) => ({ ...agent(id, name), permissionModes: modes });

const settingsEntity = (data: object = {}): Entity =>
  ({
    kind: "settings",
    id: settingsEntityId,
    seq: 1,
    data: {
      defaultPermissionMode: "full-access",
      defaultProjectTrust: "ask",
      newSessionAgent: null,
      ...data,
    },
  }) as Entity;

const sheet = () => screen.findByRole("dialog", { name: "Getting started" });
const noSheet = () => expect(screen.queryByRole("dialog", { name: "Getting started" })).toBeNull();
const heading = (name: string) => screen.findByRole("heading", { level: 2, name });
const button = (name: string) => screen.getByRole("button", { name });
const card = (name: string) => screen.getByRole("radio", { name });
const steps = () =>
  within(screen.getByRole("navigation", { name: "Steps" }))
    .getAllByRole("button")
    .map((step) => step.getAttribute("title"));
const isOff = (name: string) =>
  button(name).hasAttribute("disabled") || button(name).getAttribute("aria-disabled") === "true";

async function answerAgents(fake: FakeServer, agents: object[] = [readyAgent("fake", "Fake")]) {
  await waitFor(() => expect(fake.waiting()).toContain("agents.list"));
  await act(async () => {
    fake.replyTo("agents.list", result({ agents }));
    await flush();
  });
}

const settings = (fake: FakeServer) =>
  fake.requests.filter(({ method }) => method === "settings.update").map(({ params }) => params);

function notRunning() {
  return fakeServer({
    ...connectedState(1),
    state: "not-running",
    connectedBefore: false,
  } as never);
}

test("a fresh profile opens on the agents when the server runs, and Set up later finishes it until Help shows every step", async () => {
  const { fake, source } = await liveSource();
  const { user } = renderApp({ source, fresh: true });
  await sheet();
  await answerAgents(fake);
  expect(await heading("Pick your agent")).toBeTruthy();
  expect(steps()).toEqual(["Agents", "Permissions", "Look", "GitHub", "Notifications", "Folder"]);
  expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
  expect(screen.getByRole("link", { name: "Read the guide" }).getAttribute("href")).toBe(
    guideLink("docs/get-started.md"),
  );
  expect(gettingStartedDone()).toBe(false);
  await user.click(button("Set up later"));
  expect(gettingStartedDone()).toBe(true);
  await waitFor(noSheet);
  expect(currentView(getHistory()).kind).toBe("new");
  await user.click(button("Help"));
  await user.click(await screen.findByRole("menuitem", { name: "Getting started" }));
  await sheet();
  expect(steps()[0]).toBe("Computer");
  expect(steps()).toHaveLength(7);
  await user.click(button("Folder"));
  expect(await heading("Add your first folder")).toBeTruthy();
  await user.keyboard("{Control>},{/Control}");
  await screen.findByRole("group", { name: "General" });
  await user.keyboard("{Escape}");
  expect(await heading("Add your first folder")).toBeTruthy();
});

test("Escape, a press outside and shortcuts leave it open", async () => {
  const { source } = await liveSource();
  const { user } = renderApp({ source, fresh: true });
  const dialog = await sheet();
  await user.keyboard("{Escape}");
  fireEvent.pointerDown(document.body);
  fireEvent.click(document.body);
  await user.keyboard("{Control>}k{/Control}");
  expect(screen.getByRole("dialog")).toBe(dialog);
  expect(currentView(getHistory()).kind).toBe("start");
});

test("settings opens during Getting started and returns to it", async () => {
  const { source } = await liveSource();
  const { user } = renderApp({ source, fresh: true });
  await sheet();
  await user.keyboard("{Control>},{/Control}");
  await screen.findByRole("group", { name: "General" });
  expect(currentView(getHistory()).kind).toBe("settings");
  noSheet();
  await user.keyboard("{Escape}");
  await sheet();
  act(() => openSettings("general"));
  await screen.findByRole("group", { name: "General" });
  act(() => closeSettings());
  await sheet();
});

test("someone who already has a project never sees it, and it is marked finished", async () => {
  const { source } = await liveSource({ entities: [projectEntity("p1", "alpha")] });
  renderApp({ source, fresh: true });
  await act(async () => {});
  noSheet();
  expect(gettingStartedDone()).toBe(true);
});

test("a server that is not installed opens it on the computer, which has what gets it ready", async () => {
  const fake = fakeServer({
    ...connectedState(1),
    state: "not-installed",
    reason: "missing",
  } as never);
  renderApp({ source: createServerSource(fake.server), fresh: true });
  await sheet();
  expect(await heading("Set up this computer")).toBeTruthy();
  const area = screen.getByRole("region", { name: "This computer" });
  expect(within(area).getByRole("region", { name: "Connection" })).toBeTruthy();
  expect(isOff("Continue")).toBe(true);
});

test("the computer step follows the server from not running to running", async () => {
  const fake = notRunning();
  const { user } = renderApp({ source: createServerSource(fake.server), fresh: true });
  await sheet();
  const area = screen.getByRole("region", { name: "This computer" });
  expect(area.textContent).toContain("The server on this computer is not running");
  act(() => fake.setState({ state: "connecting", starting: true, ...onLocal }));
  expect(within(area).getByText("The server on this computer is starting.")).toBeTruthy();
  expect(area.textContent).not.toContain("The server on this computer is not running");
  expect(isOff("Continue")).toBe(true);
  await act(async () => {
    fake.setState(connectedState(1));
    await flush();
    fake.subscribed(1, { epoch: "e1", seq: 1, reset: true, entities: [] });
    await flush();
  });
  expect(within(area).getByText("Whaleshark is running on this computer")).toBeTruthy();
  await user.click(button("Continue"));
  const title = await heading("Pick your agent");
  expect(document.activeElement).toBe(title);
  await user.click(button("Computer, done"));
  expect(await heading("Set up this computer")).toBeTruthy();
});

test.each([
  ["alone", false],
  ["beside a connection", true],
])("a Linux set-up that goes on opens the computer step again, %s", async (_name, beside) => {
  writeSavedSetting("gettingStarted.step", "finished");
  const state = {
    ...connectedState(1),
    state: "not-installed",
    reason: "no-linux",
  } as never;
  const fake = fakeServer(state);
  const linux: LinuxState = { systems: [], chosen: null, setup: { step: "restart" } };
  const machines = fakeMachines([
    localSummary(state),
    ...(beside ? [sshSummary(forgeId, "Forge")] : []),
  ]);
  const desktop = {
    server: fake.server,
    machines: machines.part,
    linux: { state: async () => linux, onChange: () => () => {} } as unknown as DesktopLinux,
  };
  renderApp({ source: createServerSource(fake.server), desktop });
  await sheet();
  const area = await screen.findByRole("region", { name: "This computer" });
  expect(await within(area).findByRole("button", { name: "Restart Windows" })).toBeTruthy();
});

test("the ready agent is chosen by itself, and Continue saves it as the agent of new sessions", async () => {
  const { fake, source } = await liveSource({ entities: [settingsEntity()] });
  const { user } = renderApp({ source, fresh: true });
  await answerAgents(fake, [
    readyAgent("fake", "Fake"),
    { ...agent("other", "Other"), state: "missing" },
  ]);
  const found = await screen.findByRole("region", { name: /^Found on/ });
  expect(within(found).getByRole("radio", { name: "Fake" }).getAttribute("aria-checked")).toBe(
    "true",
  );
  const add = screen.getByRole("region", { name: "You can also add" });
  expect(within(add).getByRole("group", { name: "Other" }).textContent).toContain("Not installed");
  await user.click(button("Continue"));
  expect(await heading("How much may agents do without asking?")).toBeTruthy();
  await waitFor(() =>
    expect(settings(fake)).toMatchObject([{ newSessionAgent: { agent: "fake" } }]),
  );
});

test("the command of an install can be read on its card, but not where the card has no Install", async () => {
  const { fake, source } = await liveSource({
    entities: [settingsEntity({ agentPreferences: { off: { off: true } } })],
  });
  renderApp({ source, fresh: true });
  await answerAgents(
    fake,
    ["other", "off", "lost"].map((id) => ({
      ...agent(id, id),
      state: id === "lost" ? "unknown" : "missing",
      setup: sampleSetup,
    })),
  );
  await heading("Pick your agent");
  const group = (name: string) => within(screen.getByRole("group", { name }));
  expect(group("other").getByRole("button", { name: "Install other" })).toBeTruthy();
  const line = group("other").getByText("What will run").closest("details")!;
  expect(line.open).toBe(false);
  expect(line.textContent).toContain(sampleSetup.install!.command);
  expect(group("off").getByRole("button", { name: "Turn on off" })).toBeTruthy();
  expect(group("off").queryByText("What will run")).toBeNull();
  expect(group("lost").getByRole("button", { name: "Check again" })).toBeTruthy();
  expect(group("lost").queryByText("What will run")).toBeNull();
});

test("Continue waits for an agent, and the first that gets ready is chosen", async () => {
  const { fake, source } = await liveSource({ entities: [settingsEntity()] });
  const { user } = renderApp({ source, fresh: true });
  await answerAgents(fake, [{ ...agent("fake", "Fake"), state: "signed-out" }]);
  await heading("Pick your agent");
  expect(isOff("Continue")).toBe(true);
  expect(screen.getByText("Continue needs an agent that is ready.")).toBeTruthy();
  await user.click(button("Continue"));
  expect(await heading("Pick your agent")).toBeTruthy();
  act(() => listAgents(source));
  await answerAgents(fake);
  await waitFor(() => expect(card("Fake").getAttribute("aria-checked")).toBe("true"));
  expect(isOff("Continue")).toBe(false);
});

test("an installed agent whose sign-in is unknown is not enough, and has Sign in", async () => {
  const { fake, source } = await liveSource({ entities: [settingsEntity()] });
  renderApp({ source, fresh: true });
  await answerAgents(fake, [
    { ...readyAgent("fake", "Fake"), setup: sampleSetup, signInUnknown: true },
  ]);
  await heading("Pick your agent");
  expect(screen.getByRole("group", { name: "Fake" }).textContent).toContain("Installed");
  expect(button("Sign in to Fake")).toBeTruthy();
  expect(isOff("Continue")).toBe(true);
});

test("an installed agent says what the server knows of its sign-in", async () => {
  const { fake, source } = await liveSource({ entities: [settingsEntity()] });
  renderApp({ source, fresh: true });
  const message = "There is a token, which is not confirmed yet.";
  await answerAgents(fake, [{ ...readyAgent("fake", "Fake"), signInUnknown: true, message }]);
  await heading("Pick your agent");
  expect(screen.getByRole("group", { name: "Fake" }).textContent).toContain(message);
  expect(isOff("Continue")).toBe(true);
});

test.each(["retry", "keep"])(
  "the permission step waits for a save and lets the person %s after a refusal",
  async (action) => {
    writeSavedSetting("gettingStarted.step", "permissions");
    const { fake, source } = await liveSource({ entities: [settingsEntity()] });
    const { user } = renderApp({ source, fresh: true });
    await answerAgents(fake);
    await heading("How much may agents do without asking?");
    expect(screen.getAllByRole("radio")).toHaveLength(2);
    expect(card("Full access").getAttribute("aria-checked")).toBe("true");
    expect(
      screen.getByText("You approve every change, and every command that does more than read."),
    ).toBeTruthy();
    await user.click(card("Ask for everything"));
    expect(card("Ask for everything").getAttribute("aria-checked")).toBe("true");
    expect(settings(fake)).toEqual([{ defaultPermissionMode: "ask" }]);
    expect(isOff("Back")).toBe(true);
    expect(isOff("Agents, done")).toBe(true);
    expect(isOff("Set up later")).toBe(true);
    await user.click(button("Continue"));
    await act(async () =>
      fake.replyTo("settings.update", {
        outcome: "error",
        code: "invalid_params",
        message: "Change refused.",
      }),
    );
    expect(readSavedSetting("gettingStarted.step")).toBe("permissions");
    expect(screen.getByRole("alert").textContent).toContain("Change refused.");
    expect(card("Full access").getAttribute("aria-checked")).toBe("true");
    expect(isOff("Continue")).toBe(true);
    expect(isOff("Set up later")).toBe(true);
    if (action === "retry") {
      await user.click(card("Ask for everything"));
      expect(isOff("Continue")).toBe(true);
      await act(async () => {
        fake.changed(1, "e1", 1, 2, [
          { ...settingsEntity({ defaultPermissionMode: "ask" }), seq: 2 },
        ]);
        fake.replyTo("settings.update", result({}));
        await flush();
      });
      expect(card("Ask for everything").getAttribute("aria-checked")).toBe("true");
    } else {
      await user.click(button("Keep Full access"));
      expect(settings(fake)).toEqual([]);
    }
    await user.click(button("Continue"));
    expect(await heading("Make it yours")).toBeTruthy();
  },
);

async function chooseFullAccess() {
  writeSavedSetting("gettingStarted.step", "permissions");
  const { fake, source } = await liveSource({
    entities: [settingsEntity({ defaultPermissionMode: "ask" })],
  });
  const { user } = renderApp({ source, fresh: true });
  await answerAgents(fake);
  await heading("How much may agents do without asking?");
  await user.click(card("Full access"));
  return { fake, user };
}

test("a lost permission reply waits for fresh settings before offering what to keep", async () => {
  const { fake, user } = await chooseFullAccess();
  expect(settings(fake)).toEqual([{ defaultPermissionMode: "full-access" }]);
  await act(async () => {
    fake.changed(1, "e1", 1, 2, [
      {
        ...settingsEntity({ defaultPermissionMode: "ask", defaultProjectTrust: "trusted" }),
        seq: 2,
      },
    ]);
    fake.replyTo("settings.update", { outcome: "failure", reason: "connection_lost" });
    await flush();
  });
  expect(screen.getByRole("alert").textContent).toContain("Could not confirm the change.");
  expect(screen.queryByRole("button", { name: /^Keep / })).toBeNull();
  await act(async () => fake.setState({ state: "connecting", ...onLocal }));
  expect(screen.queryByRole("button", { name: /^Keep / })).toBeNull();
  expect(isOff("Continue")).toBe(true);
  await act(async () => fake.setState(connectedState(2)));
  expect(screen.queryByRole("button", { name: /^Keep / })).toBeNull();
  await act(async () => {
    fake.subscribed(2, {
      epoch: "e1",
      seq: 3,
      reset: true,
      entities: [{ ...settingsEntity({ defaultProjectTrust: "trusted" }), seq: 3 }],
    });
    await flush();
  });
  expect(isOff("Continue")).toBe(true);
  await user.click(button("Keep Full access"));
  expect(isOff("Continue")).toBe(false);
});

test.each(["timeout", "queued choice"])(
  "an unconfirmed permission stays unresolved after a %s",
  async (scenario) => {
    const { fake, user } = await chooseFullAccess();
    const queued = scenario === "queued choice";
    if (queued) {
      await user.click(card("Ask for everything"));
      expect(card("Ask for everything").getAttribute("aria-checked")).toBe("true");
    }
    expect(settings(fake)).toEqual([{ defaultPermissionMode: "full-access" }]);
    await act(async () => {
      if (queued) fake.setState({ state: "connecting", ...onLocal });
      fake.replyTo("settings.update", {
        outcome: "failure",
        reason: queued ? "connection_lost" : "timeout",
      });
      await flush();
    });
    expect(screen.queryByRole("button", { name: /^Keep / })).toBeNull();
    expect(isOff("Continue")).toBe(true);
    expect(settings(fake)).toEqual([]);
    await act(async () => {
      const entities = [{ ...settingsEntity(), seq: 2 }];
      if (queued) {
        fake.setState(connectedState(2));
        fake.subscribed(2, { epoch: "e1", seq: 2, reset: true, entities });
      } else fake.changed(1, "e1", 1, 2, entities);
      await flush();
    });
    expect(isOff("Continue")).toBe(true);
    await user.click(button("Keep Full access"));
    expect(isOff("Continue")).toBe(false);
  },
);

test("Start uses the highlighted agent and leaves the signed-out default saved", async () => {
  const agents = [
    { ...readyAgent("away", "Away"), state: "signed-out" },
    readyAgent("fake", "Fake"),
  ];
  const { fake, source } = await liveSource({
    agents,
    entities: [
      settingsEntity({
        newSessionAgent: { agent: "away", model: null, thinkingLevel: null, fast: false },
      }),
    ],
  });
  const { user } = renderApp({ source, fresh: true });
  await answerAgents(fake, agents);
  await heading("Pick your agent");
  expect(card("Fake").getAttribute("aria-checked")).toBe("true");
  await user.click(button("Continue"));
  await heading("How much may agents do without asking?");
  await user.click(button("Continue"));
  await user.click(button("Continue"));
  await user.click(screen.getByRole("button", { name: /^(Skip|Continue)$/ }));
  await user.click(button("Continue"));
  await heading("Add your first folder");
  act(() => fake.changed(1, "e1", 1, 2, [projectEntity("p1", "alpha")]));
  await user.click(button("Start"));
  await waitFor(noSheet);
  expect(settings(fake)).toEqual([]);
  await act(async () => {
    fake.replyTo("worktrees.bases", { outcome: "failure", reason: "timeout" });
    await flush();
  });
  await user.type(screen.getByRole("textbox", { name: "Message" }), "Hello{Enter}");
  expect(fake.requests.find(({ method }) => method === "sessions.start")?.params).toMatchObject({
    agent: "fake",
    project: "p1",
  });
});

test.each(["a previous pick", "a folder switch"])(
  "Start respects the folder's model with %s",
  async (scenario) => {
    writeSavedSetting("gettingStarted.step", "project");
    const choice = {
      agent: "sample-ready",
      model: "sample-large",
      thinkingLevel: null,
      fast: false,
    };
    const folder = { ...project("beta"), startAgent: { ...choice, model: "sample-small" } };
    const source = createMockSource({
      settings: { ...sampleSettings, newSessionAgent: choice },
      projects: scenario === "a previous pick" ? [folder] : [project("alpha"), folder],
      sessions: [],
    });
    const start = vi.spyOn(source, "startSession");
    const { user } = renderApp({ source });
    if (scenario === "a previous pick") {
      await user.click(
        await screen.findByRole("button", { name: /^Agent and model, .*Sample small/ }),
      );
      await user.click(button("Sample agent, no auto mode"));
      await user.keyboard("{Escape}");
    }
    await act(async () => showView({ kind: "start" }));
    await heading("Add a folder");
    await user.click(button("Start"));
    await waitFor(noSheet);
    if (scenario === "a folder switch") {
      const picker = screen.getByRole("combobox", { name: "Folder" });
      expect(picker.textContent).toContain("alpha");
      await user.click(picker);
      await user.click(await screen.findByRole("option", { name: "beta" }));
    }
    await user.type(screen.getByRole("textbox", { name: "Message" }), "Hello{Enter}");
    expect(start.mock.calls[0]?.[0]).toMatchObject({ project: "beta", model: "sample-small" });
  },
);

test("closed half way, it opens again at the first step that is not done", async () => {
  const first = await liveSource({ agents: [readyAgent("fake", "Fake")] });
  const { user, unmount } = renderApp({ source: first.source, fresh: true });
  await answerAgents(first.fake);
  await heading("Pick your agent");
  await user.click(button("Continue"));
  await user.click(button("Continue"));
  expect(await heading("Make it yours")).toBeTruthy();
  unmount();
  const next = await liveSource({ agents: [readyAgent("fake", "Fake")] });
  renderApp({ source: next.source, fresh: true });
  await answerAgents(next.fake);
  expect(await heading("Make it yours")).toBeTruthy();
});

test("a look, the zoom and the message size change at once", async () => {
  writeSavedSetting("gettingStarted.step", "look");
  const { user } = renderApp({ source: createMockSource({ projects: [], sessions: [] }) });
  await act(async () => showView({ kind: "start" }));
  await heading("Make it yours");
  await user.click(card("Dark"));
  expect(readSavedSetting("theme")).toBe("dark");
  await user.click(button("Zoom: larger"));
  expect(readSavedSetting("interfaceSize")).toBeGreaterThan(100);
  const size = readSavedSetting("messageTextSize");
  await user.click(button("Message size: larger"));
  expect(readSavedSetting("messageTextSize")).toBe(size + 1);
});

test("GitHub is skipped without an account, and Check again finds one", async () => {
  writeSavedSetting("gettingStarted.step", "github");
  const git = createMockGitSource({
    repositories: {},
    account: { state: "signed-out", message: "" },
  });
  const { user } = renderApp({ source: createMockSource({ projects: [], sessions: [] }), git });
  await act(async () => showView({ kind: "start" }));
  await heading("Connect GitHub");
  expect(await screen.findByText("gh auth login")).toBeTruthy();
  expect(button("Skip")).toBeTruthy();
  git.setAccount({ state: "signed-in", login: "ada" });
  await user.click(button("Check again"));
  expect(await screen.findByText("ada")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Skip" })).toBeNull();
  await user.click(button("Continue"));
  expect(await heading("Know when an agent needs you")).toBeTruthy();
});

test("a computer that needs GitHub's tool by hand gets the server's reason and the guide for Linux", async () => {
  writeSavedSetting("gettingStarted.step", "github");
  const git = createMockGitSource({
    repositories: {},
    account: { state: "unavailable", message: "GitHub's tool is too old." },
  });
  renderApp({ source: createMockSource({ projects: [], sessions: [] }), git });
  await act(async () => showView({ kind: "start" }));
  expect(await screen.findByText("GitHub's tool is too old.")).toBeTruthy();
  const guide = screen.getByRole("link", { name: "How to install GitHub's tool" });
  expect(guide.getAttribute("href")).toContain("install_linux");
});

test("one switch turns every notification off, and back to what it was", async () => {
  writeSavedSetting("gettingStarted.step", "notifications");
  writeSavedSetting("notify.finished", "off");
  const before = readSavedSetting("notify.question");
  const show = vi.fn(async () => {});
  const notifications: DesktopNotifications = {
    supported: async () => true,
    focused: async () => true,
    onFocusChange: () => () => {},
    show,
    close: () => {},
    setBadge: async () => true,
    onClick: () => () => {},
  };
  const { user } = renderApp({
    source: createMockSource({ projects: [], sessions: [] }),
    desktop: { notifications },
  });
  await act(async () => showView({ kind: "start" }));
  await heading("Know when an agent needs you");
  const everything = screen.getByRole("switch", { name: "Notifications" });
  await user.click(everything);
  expect(readSavedSetting("notify.on")).toBe(false);
  await user.click(everything);
  expect(readSavedSetting("notify.on")).toBe(true);
  expect(readSavedSetting("notify.question")).toBe(before);
  expect(readSavedSetting("notify.finished")).toBe("off");
  await user.click(button("Send a test"));
  expect(show).toHaveBeenCalledOnce();
});

test("Start waits for a project, then opens a new session with it", async () => {
  writeSavedSetting("gettingStarted.step", "project");
  const { fake, source } = await liveSource({ agents: [readyAgent("fake", "Fake")] });
  const { user } = renderApp({ source, fresh: true });
  await answerAgents(fake);
  await heading("Add your first folder");
  expect(isOff("Start")).toBe(true);
  act(() => fake.changed(1, "e1", 1, 2, [projectEntity("p1", "alpha")]));
  await waitFor(() => expect(isOff("Start")).toBe(false));
  expect(within(screen.getByRole("list", { name: "Folders" })).getByText("alpha")).toBeTruthy();
  await user.click(button("Start"));
  expect(gettingStartedDone()).toBe(true);
  await waitFor(noSheet);
  expect((await screen.findByRole("combobox", { name: "Folder" })).textContent).toContain("alpha");
  expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Message" }));
});

test("adding a project comes back to the step with the project listed", async () => {
  writeSavedSetting("gettingStarted.step", "project");
  const source = createMockSource({ projects: [], sessions: [] });
  const { user } = renderApp({ source, fresh: true });
  await act(async () => showView({ kind: "start" }));
  await heading("Add your first folder");
  await user.click(button("Another folder or repository"));
  const dialog = await screen.findByRole("dialog", { name: "Add folder" });
  await user.type(within(dialog).getByRole("textbox"), "/home/user");
  await user.click(await within(dialog).findByRole("button", { name: "user" }));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Add folder" })).toBeNull());
  await sheet();
  expect(screen.getByRole("list", { name: "Folders" }).textContent).toContain("user");
});

test("the first project can be a new folder, which only needs a name", async () => {
  writeSavedSetting("gettingStarted.step", "project");
  const source = createMockSource({ projects: [], sessions: [], folders: treeWith() });
  const { user } = renderApp({ source, fresh: true });
  await act(async () => showView({ kind: "start" }));
  await heading("Add your first folder");
  expect(screen.getByText(/^No code yet\?/)).toBeTruthy();
  await user.click(button("Make a new folder"));
  const dialog = await screen.findByRole("dialog", { name: "Add folder" });
  const name = within(dialog).getByLabelText("Name of the new folder");
  await waitFor(() => expect(document.activeElement).toBe(name));
  await user.type(name, "My app{Enter}");
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Add folder" })).toBeNull());
  await sheet();
  expect(screen.getByRole("list", { name: "Folders" }).textContent).toContain("My app");
  expect(screen.queryByText(/^No code yet\?/)).toBeNull();
});

const tickFolders = async (...repositories: string[]) => {
  writeSavedSetting("gettingStarted.step", "project");
  const source = createMockSource({
    projects: [],
    sessions: [],
    folders: treeWith(...repositories),
  });
  const view = renderApp({ source, fresh: true });
  await act(async () => showView({ kind: "start" }));
  await screen.findByRole("list", { name: "Git folders on this computer" });
  return { ...view, source };
};
const projectNames = (source: SessionSource) => source.getState()!.projects.map(({ name }) => name);

test("Git folders are listed with their use, and nothing is ticked or added by itself", async () => {
  const { user, source } = await tickFolders("whaleshark", "api-gateway", "docs-site");
  const boxes = screen.getAllByRole("checkbox");
  expect(boxes).toHaveLength(3);
  expect(boxes.filter((box) => box.getAttribute("aria-checked") === "true")).toEqual([]);
  expect(
    screen.getByRole("checkbox", { name: /^whaleshark ~\/code\/whaleshark used today$/ }),
  ).toBeTruthy();
  expect(isOff("Start")).toBe(true);
  await user.click(screen.getByRole("checkbox", { name: /^whaleshark/ }));
  expect(button("Add it and start")).toBeTruthy();
  await user.click(screen.getByRole("checkbox", { name: /^docs-site/ }));
  expect(button("Add them and start")).toBeTruthy();
  expect(projectNames(source)).toEqual([]);
});

test("the ticked folders become projects that are not trusted yet, and a session starts in the first", async () => {
  const { user, source } = await tickFolders("whaleshark", "api-gateway", "docs-site");
  await user.click(screen.getByRole("checkbox", { name: /^api-gateway/ }));
  await user.click(screen.getByRole("checkbox", { name: /^docs-site/ }));
  await user.click(button("Add them and start"));
  await waitFor(noSheet);
  expect(projectNames(source).sort()).toEqual(["api-gateway", "docs-site"]);
  expect(source.getState()!.projects.map(({ trust }) => trust)).not.toContain("trusted");
  expect((await screen.findByRole("combobox", { name: "Folder" })).textContent).toContain(
    "api-gateway",
  );
});

test("a folder that cannot be added keeps the step open and says why", async () => {
  const { user, source } = await tickFolders("whaleshark", "api-gateway", "docs-site");
  const add = source.addProject.bind(source);
  vi.spyOn(source, "addProject").mockImplementation((path) =>
    path.endsWith("docs-site")
      ? Promise.resolve({ ok: false, failure: { message: "It is gone." } } as never)
      : add(path),
  );
  await user.click(screen.getByRole("checkbox", { name: /^api-gateway/ }));
  await user.click(screen.getByRole("checkbox", { name: /^docs-site/ }));
  await user.click(button("Add them and start"));
  expect((await screen.findByRole("alert")).textContent).toBe(
    "docs-site could not be added. It is gone.",
  );
  await sheet();
  expect(screen.getByRole("list", { name: "Folders" }).textContent).toBe("api-gateway");
  expect(screen.queryByRole("checkbox", { name: /^api-gateway/ })).toBeNull();
  await user.click(screen.getByRole("checkbox", { name: /^docs-site/ }));
  await user.click(button("Start"));
  await waitFor(noSheet);
});

test("more than five Git folders wait behind Show all", async () => {
  const { user } = await tickFolders("a", "b", "c", "d", "e", "f", "g");
  expect(screen.getAllByRole("checkbox")).toHaveLength(5);
  await user.click(button("Show all 7"));
  expect(screen.getAllByRole("checkbox")).toHaveLength(7);
});

test("the Git folders in Windows come after the ones in Linux, and nothing is ticked", async () => {
  writeSavedSetting("gettingStarted.step", "project");
  const source = createMockSource({
    projects: [],
    sessions: [],
    folders: windowsTreeWith(["api"], ["shop"]),
  });
  const find = source.findGitFolders;
  let answer = () => {};
  const held = new Promise<void>((resolve) => (answer = resolve));
  vi.spyOn(source, "findGitFolders").mockImplementation(async (place) => {
    if (place === "windows") await held;
    return find(place);
  });
  const { user } = renderApp({ source, fresh: true });
  await act(async () => showView({ kind: "start" }));
  await screen.findByRole("list", { name: "Git folders on this computer" });
  expect(screen.getByText("Looking for Git folders in Windows…")).toBeTruthy();
  await act(async () => answer());
  const list = await screen.findByRole("list", { name: "In Windows" });
  expect(screen.getByText(/^Agents and Git are slower/)).toBeTruthy();
  const box = within(list).getByRole("checkbox", {
    name: String.raw`shop C:\Users\ada\source\repos\shop used today`,
  });
  expect(box.getAttribute("aria-checked")).toBe("false");
  await user.click(box);
  await user.click(button("Add it and start"));
  await waitFor(noSheet);
  expect(source.getState()!.projects.map(({ path }) => path)).toEqual([
    "/mnt/c/Users/ada/source/repos/shop",
  ]);
});

test.each([
  [["shop"], false],
  [[], true],
])("with only %j in Windows, a new folder is offered first: %s", async (inWindows, first) => {
  writeSavedSetting("gettingStarted.step", "project");
  const source = createMockSource({
    projects: [],
    sessions: [],
    folders: windowsTreeWith([], inWindows),
  });
  renderApp({ source, fresh: true });
  await act(async () => showView({ kind: "start" }));
  if (first) expect(await screen.findByText(/^No code yet\?/)).toBeTruthy();
  else {
    await screen.findByRole("list", { name: "In Windows" });
    expect(screen.queryByText(/^No code yet\?/)).toBeNull();
  }
});

test("a server that cannot look for Git folders is not asked", async () => {
  writeSavedSetting("gettingStarted.step", "project");
  const { fake, source } = await liveSource({ agents: [readyAgent("fake", "Fake")] });
  renderApp({ source, fresh: true });
  await answerAgents(fake);
  await heading("Add your first folder");
  expect(fake.waiting()).not.toContain("folders.repositories");
  expect(screen.queryByText("Looking for Git folders…")).toBeNull();
  expect(button("Another folder or repository")).toBeTruthy();
});

test("the new session opens in the folder that was just made, also with other projects", async () => {
  writeSavedSetting("gettingStarted.step", "project");
  const source = createMockSource({ projects: [project("p1", "alpha")], sessions: [] });
  const { user } = renderApp({ source, fresh: true });
  await act(async () => showView({ kind: "start" }));
  await heading("Add a folder");
  await user.click(button("Make a new folder"));
  const dialog = await screen.findByRole("dialog", { name: "Add folder" });
  await user.type(within(dialog).getByLabelText("Name of the new folder"), "Zebra{Enter}");
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Add folder" })).toBeNull());
  await sheet();
  await waitFor(() => expect(isOff("Start")).toBe(false));
  await user.click(button("Start"));
  await waitFor(noSheet);
  expect((await screen.findByRole("combobox", { name: "Folder" })).textContent).toContain("Zebra");
});

test("the new session screen shows the connection notice when the server is not running", async () => {
  renderApp({ source: createServerSource(notRunning().server) });
  await act(async () => {});
  const field = await screen.findByRole("textbox", { name: "Message" });
  const notice = screen.getByRole("region", { name: "Connection" });
  expect(notice.textContent).toContain("The server on this computer is not running");
  expect(notice.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test("an unavailable Windows server leaves its choice reachable from Getting started", async () => {
  const fake = fakeServer({
    ...onLocal,
    state: "unavailable",
    connectedBefore: false,
    message: "Reinstall Whaleshark.",
  });
  const { user } = renderApp({
    source: createServerSource(fake.server),
    fresh: true,
    desktop: {
      platform: "windows",
      localServer: true,
      windowsServer: {
        active: "windows",
        selected: async () => "windows",
        choose: async () => ({ ok: true }),
      },
    },
  });
  const dialog = within(await sheet());
  expect(dialog.getByText("Reinstall Whaleshark.")).toBeTruthy();
  expect(dialog.getByRole("button", { name: "Try again" })).toBeTruthy();
  await user.click(dialog.getByRole("button", { name: "Choose Windows or Linux in WSL" }));
  expect(await screen.findByText("Run the server in")).toBeTruthy();
  expect(gettingStartedDone()).toBe(false);
});
