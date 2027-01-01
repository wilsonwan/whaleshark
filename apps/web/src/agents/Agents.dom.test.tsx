import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { maxModels, type Entity, type SetupRun, type SetupStep } from "@whaleshark/protocol";
import { beforeEach, describe, expect, onTestFinished, test, vi } from "vite-plus/test";
import { deferred } from "../test/agents";
import { fakeTurn } from "../test/fake-turn";
import { setupUser, useFastClock } from "../test/fast-clock";
import {
  SourceProvider,
  noCapabilities,
  type Agent,
  type MachineSettings,
  type Model,
  type Outcome,
  failed,
  ok,
} from "../sessions";
import { createMockSource, sampleAgents, sampleSettings } from "../sessions/mock";
import { closeSettings, openSettings, resetOverlays } from "../shell/overlays";
import { createWorkspace, renderApp } from "../test/app";
import { agentButton, openPicker, pickerName } from "../test/composer-picker";
import { project, session } from "../test/sessions";
import { connectedState, fakeServer, liveSource, onLocal, restart, result } from "../test/server";
import { fakeMachines, forgeId, localSummary, sshSummary } from "../test/machines";
import { listAgents, listModels } from "../new-session";
import { AgentsPage } from "./Agents";
import { openAgentSettings } from "./open";
import { sampleSetup } from "./mock";

beforeEach(useFastClock);
beforeEach(resetOverlays);

/** As a server offers it that does not say what a sign-in needs next. */
const oldSetup = {
  ...sampleSetup,
  signIn: { command: "sample login", docs: null, provider: false },
};
const target: Agent = {
  id: "future",
  name: "Future",
  state: "signed-out",
  version: "1.2",
  message: "Please sign in.",
  modes: null,
  capabilities: noCapabilities,
  setup: oldSetup,
};
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>("button", { name });
const sample = (agents: readonly Agent[]) =>
  createMockSource({ projects: [project("p1")], sessions: [] }, { agents });

const manyAgents = () =>
  sample([
    ...sampleAgents,
    { ...target, name: "Claude Code", id: "claudecode", setup: undefined },
    {
      ...target,
      id: "docs",
      name: "Manual",
      state: "missing",
      setup: { install: { command: null, docs: "https://example.org/how" }, signIn: null },
    },
  ]);

test("Settings opened from the palette offers to set up agents, and New session does not", async () => {
  const source = manyAgents();
  const start = vi.spyOn(source, "setupStart");
  const { user } = renderApp({ source });
  await waitFor(() => expect(pickerName()).toContain("Sample agent"));
  expect(screen.queryByRole("button", { name: /^(Sign in|Install|Update)/ })).toBeNull();

  await user.keyboard("{Control>}k{/Control}");
  const palette = await screen.findByRole("dialog", { name: "Command palette" });
  await user.click(within(palette).getByRole("combobox"));
  await user.paste("agent settings");
  await user.keyboard("{Enter}");
  const page = within(await screen.findByRole("group", { name: "Agents" }));
  const outdated = "Sample agent, out of date";
  expect(await page.findByRole("button", { name: `Update ${outdated}` })).toBeTruthy();
  expect(start).not.toHaveBeenCalled();
});

async function manyAgentsPage() {
  const { user } = renderApp({ source: manyAgents() });
  act(() => openSettings("agents"));
  const page = within(await screen.findByRole("group", { name: "Agents" }));
  await page.findByRole("button", { name: "Update Sample agent, out of date" });
  return { user, page };
}

test("Settings show the machine’s agents in order, with their messages, versions and only offered actions", async () => {
  const { page } = await manyAgentsPage();
  const rows = await page.findAllByRole("group", { name: /./ });
  const names = (agents: readonly Agent[]) => agents.map((a) => a.name);
  expect(rows.map((row) => row.getAttribute("aria-label"))).toEqual([
    ...names(sampleAgents.filter((a) => a.state !== "missing")),
    "Claude Code",
    ...names(sampleAgents.filter((a) => a.state === "missing")),
    "Manual",
  ]);
  const absent = within(page.getByRole("region", { name: "Not installed" }));
  expect(absent.getAllByRole("group", { name: /./ })).toHaveLength(2);
  for (const [index, state] of [
    "Ready",
    "Ready",
    "Needs an update",
    "Signed out",
    "Unknown",
    "Signed out",
  ].entries()) {
    expect(within(rows[index]!).getByText(state)).toBeTruthy();
  }
  expect(within(rows[5]!).getByText("Please sign in.")).toBeTruthy();
  expect(within(rows[5]!).getByText("1.2")).toBeTruthy();
  expect(
    within(rows[5]!)
      .queryAllByRole("button")
      .map((each) => each.textContent),
  ).toEqual(["Claude Code"]);
  expect(page.getByRole("link", { name: "How to install Manual" }).getAttribute("href")).toBe(
    "https://example.org/how",
  );
});

test("an agent that is signed in can be signed in again from its actions", async () => {
  const { user, page } = await manyAgentsPage();
  await user.click(page.getByRole("button", { name: "Sample agent" }));
  await user.click(await page.findByRole("button", { name: "Actions for Sample agent" }));
  await user.click(await screen.findByRole("menuitem", { name: "Sign in again" }));
  expect(await screen.findByRole("dialog", { name: "Sign in to Sample agent" })).toBeTruthy();
});

test("New session keeps the draft while a signed-out agent is picked and signed in from Settings", async () => {
  const source = sample([{ ...target, name: "Chosen", id: "other", state: "ready" }, target]);
  const start = vi.spyOn(source, "setupStart");
  const { user } = renderApp({ source });
  const field = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
  await user.click(field);
  await user.paste("Keep this");
  await waitFor(() => expect(pickerName()).toContain("Chosen"));
  expect(screen.queryByRole("button", { name: "Sign in to Future" })).toBeNull();
  await openPicker(user);
  expect(agentButton("Future").disabled).toBe(false);
  await user.click(agentButton("Future"));
  expect(pickerName()).toContain("Future");
  const note = screen.getByRole("note", { name: "Future problem" });
  expect(note.textContent).toContain("Please sign in.");
  await user.click(within(note).getByRole("button", { name: "Open in Settings" }));
  const page = within(await screen.findByRole("group", { name: "Agents" }));
  await user.click(await page.findByRole("button", { name: "Sign in to Future" }));
  expect(screen.queryByRole("link")).toBeNull();
  await user.click(button("Start"));
  expect(start.mock.calls).toEqual([[{ agent: "future", action: "signIn" }]]);
  const line = await screen.findByLabelText<HTMLInputElement>("Type into Future");
  expect(line.type).toBe("password");
  await user.click(screen.getByRole("switch", { name: "Hide what I type" }));
  expect(line.type).toBe("text");
  await user.type(line, "abc{Enter}");
  expect(await screen.findByText("Future: Ready")).toBeTruthy();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByText("Future: Ready")).toBeNull());
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("group", { name: "Agents" })).toBeNull());
  expect(pickerName()).toContain("Future");
  await openPicker(user);
  expect(screen.queryByRole("note", { name: "Future problem" })).toBeNull();
  expect(field.value).toBe("Keep this");
});

async function pageWith(agent: Agent = target, features: string[] = []) {
  const { fake, source } = await liveSource({ state: connectedState(1, "0.0.0", features) });
  const user = setupUser();
  render(
    <SourceProvider source={source}>
      <AgentsPage />
    </SourceProvider>,
  );
  expect(screen.getByText("Loading agents…")).toBeTruthy();
  await act(async () => fake.replyTo("agents.list", result({ agents: [agent] })));
  const run: SetupRun = {
    id: crypto.randomUUID(),
    agent: agent.id,
    action: agent.state === "signed-out" ? "signIn" : "install",
    started: 5,
    state: "running",
    ended: null,
    check: null,
    exitCode: null,
  };
  function output(text: string, link?: string, connection = 1) {
    act(() =>
      fake.emit({
        kind: "event",
        connection,
        name: "agents.setupOutput",
        data: { run: run.id, text, link },
      }),
    );
  }
  return { user, fake, source, run, output };
}

test("provider preview, early private output, explicit link activation, one pending line and confirmed Stop", async () => {
  const logged = (["debug", "log", "info", "warn", "error"] as const).map((method) =>
    vi.spyOn(console, method),
  );
  const { user, fake, run, output } = await pageWith({
    ...target,
    setup: { install: null, signIn: { provider: true, command: "run  <provider> ", docs: null } },
  });
  expect(button(/^Sign in /).disabled).toBe(true);
  await act(async () => fake.replyTo("agents.setupRuns", result({ runs: [] })));
  await user.click(button(/^Sign in /));
  expect(button("Start").disabled).toBe(true);
  const provider = screen.getByLabelText(/Provider/);
  await user.type(provider, "X-1");
  expect(document.querySelector("pre")?.textContent).toBe("run  X-1 ");
  await user.click(button("Start"));
  expect(fake.requests[0]?.params).toStrictEqual({
    agent: "future",
    action: "signIn",
    provider: "X-1",
  });
  output("https://example.org/plain");
  await act(async () => fake.replyTo("agents.setupStart", result({ run })));
  const viewport = await screen.findByRole("region", { name: "Setup output" });
  expect(viewport.textContent).toBe("https://example.org/plain");
  expect(screen.queryByRole("link")).toBeNull();
  Object.defineProperties(viewport, { scrollHeight: { value: 200 }, clientHeight: { value: 50 } });
  output("hello", "https://example.org/first");
  expect(viewport.scrollTop).toBe(200);
  viewport.scrollTop = 15;
  fireEvent.scroll(viewport);
  const address = "https://example.org/?code=";
  const link = address + "a".repeat(2048 - address.length);
  output("", link);
  output("other");
  expect(viewport.scrollTop).toBe(15);
  const action = screen.getByRole("link", { name: "Open the sign-in page" });
  expect(action.textContent).toContain(link);
  expect(screen.queryByText("https://example.org/first")).toBeNull();
  const open = vi.fn();
  action.addEventListener("click", (event) => {
    event.preventDefault();
    open(action.getAttribute("href"));
  });
  for (const invalid of ["http://example.org", "https://", link + "a"]) output("", invalid);
  expect(open).not.toHaveBeenCalled();
  await user.click(action);
  expect(open).toHaveBeenCalledWith(link);
  const field = screen.getByLabelText<HTMLInputElement>("Type into Future");
  await user.click(field);
  for (const invalid of ["\x1b[A", "one\ntwo", "😀".repeat(4097)]) {
    await user.paste(invalid);
    expect(field.value).toBe("");
  }
  fireEvent.keyDown(field, { key: "Enter", isComposing: true });
  await user.keyboard("{ArrowLeft}{ArrowRight}");
  expect(fake.requests).toEqual([]);
  for (const [press, key] of [
    ["{ArrowUp}", "up"],
    ["{ArrowDown}", "down"],
    ["{Enter}", "enter"],
  ] as const) {
    await user.keyboard(press);
    expect(fake.requests.map((r) => r.params)).toEqual([{ run: run.id, key }]);
    await act(async () => fake.replyTo("agents.setupInput", result({})));
  }
  await user.type(field, "test-line{ArrowUp}{ArrowDown}{Enter}");
  expect(field.value).toBe("");
  await user.type(field, "next{Enter}");
  expect(button("Send").disabled).toBe(true);
  expect(fake.requests.map((r) => r.params)).toEqual([{ run: run.id, text: "test-line" }]);
  await act(async () => fake.replyTo("agents.setupInput", result({})));
  await user.click(button("Send"));
  expect(fake.requests[0]?.params).toEqual({ run: run.id, text: "next" });
  await user.keyboard("{Escape}");
  expect(await screen.findByRole("dialog", { name: "Stop signing in?" })).toBeTruthy();
  await user.keyboard("{Escape}");
  expect(fake.waiting()).toEqual(["agents.setupInput"]);
  await user.click(screen.getByText("Close"));
  const question = await screen.findByRole("dialog", { name: "Stop signing in?" });
  await user.click(within(question).getByRole("button", { name: "Stop" }));
  expect(fake.requests.at(-1)?.params).toEqual({ run: run.id });
  await act(async () => fake.replyTo("agents.setupStop", result({})));
  expect(button("Stopping…").disabled).toBe(true);
  act(() =>
    fake.emit({
      kind: "event",
      connection: 1,
      name: "agents.setupChanged",
      data: { run: { ...run, state: "stopped", ended: 8, check: "ready" } },
    }),
  );
  expect(screen.getByText("Command: Stopped")).toBeTruthy();
  expect(screen.getByText(/Ready does not confirm/)).toBeTruthy();
  expect(viewport.textContent).toContain("hello");
  await user.keyboard("{Escape}");
  expect(document.body.textContent).not.toContain("example.org/plain");
  const logs = logged.flatMap((spy) => spy.mock.calls.flat()).join(" ");
  for (const spy of logged) spy.mockRestore();
  for (const value of ["X-1", "test-line", link, "example.org/plain"]) {
    expect(logs).not.toContain(value);
    expect(JSON.stringify(localStorage)).not.toContain(value);
    expect(JSON.stringify(sessionStorage)).not.toContain(value);
  }
});

test("an older server still shows states and a failed read can be retried", async () => {
  const { fake, user } = await pageWith();
  await act(async () =>
    fake.replyTo("agents.setupRuns", {
      outcome: "error",
      code: "internal",
      message: "Cannot list runs",
    }),
  );
  expect(screen.getByText("Cannot list runs")).toBeTruthy();
  await user.click(button("Try again"));
  await act(async () =>
    fake.replyTo("agents.setupRuns", { outcome: "error", code: "unknown_method", message: "Old" }),
  );
  expect(screen.queryByRole("button", { name: /^Sign in / })).toBeNull();
  expect(screen.getByText("Signed out")).toBeTruthy();
  act(() => fake.setState({ ...onLocal, state: "not-running", connectedBefore: true }));
  expect(screen.getByText("Connect to forge to see its agents.")).toBeTruthy();
  act(() => fake.setState(connectedState(2)));
  expect(fake.waiting()).toContain("agents.setupRuns");
});

test("a variable half typed on an agent's page outlives a lost connection and can still be saved", async () => {
  const ready: Agent = { ...target, state: "ready" };
  const { fake, user } = await pageWith(ready);
  const settings = {
    kind: "settings",
    id: "machine",
    seq: 2,
    data: {
      defaultPermissionMode: "default",
      defaultProjectTrust: "ask",
      branchPrefix: "",
      agentPreferences: { future: { env: [{ name: "REGION", value: "north" }] } },
    },
  } as Entity;
  act(() => fake.changed(1, "e1", 1, 2, [settings]));
  await user.click(button("Future"));
  await user.click(screen.getByText("Advanced"));
  await user.click(button("Edit REGION"));
  const value = screen.getByRole<HTMLInputElement>("textbox", { name: "Value" });
  await user.clear(value);
  await user.type(value, "south");

  act(() => fake.setState({ ...onLocal, state: "not-running", connectedBefore: true }));
  expect(screen.getByRole("textbox", { name: "Value" })).toBe(value);
  expect(button("Save").disabled).toBe(true);
  await act(() => restart(fake, [structuredClone(settings)]));
  while (fake.waiting().includes("agents.list"))
    await act(async () => fake.replyTo("agents.list", result({ agents: [ready] }, 2)));
  expect(screen.getByRole("textbox", { name: "Value" })).toBe(value);
  expect(value.value).toBe("south");
  await user.click(button("Save"));
  expect(screen.queryByText("REGION is already set.")).toBeNull();
  const update = fake.requests.find(({ method }) => method === "settings.update");
  expect(update?.params).toMatchObject({
    agentPreferences: { future: { env: [{ name: "REGION", value: "south" }] } },
  });
  await user.click(button("Back to agents"));
});

const missing: Agent = { ...target, state: "missing" };
const asking: Agent = {
  ...missing,
  setup: { ...sampleSetup, install: { ...sampleSetup.install, unattended: undefined } },
};

async function begin(agent: Agent) {
  const context = await pageWith(agent);
  const { fake, user, run } = context;
  await act(async () => fake.replyTo("agents.setupRuns", result({ runs: [] })));
  await user.click(
    button(
      run.action === "signIn" ? /^Sign in / : agent.state === "outdated" ? /^Update / : /^Install /,
    ),
  );
  if (run.action === "signIn") await user.click(button("Start"));
  expect(fake.requests[0]?.params).toStrictEqual({ agent: agent.id, action: run.action });
  return context;
}

test("a failed command shows its exit code and the check that follows, without offering Sign in", async () => {
  const { fake, run } = await begin(asking);
  await act(async () => fake.replyTo("agents.setupStart", result({ run })));
  act(() =>
    fake.emit({
      kind: "event",
      connection: 1,
      name: "agents.setupChanged",
      data: { run: { ...run, state: "failed", check: "outdated", ended: 9, exitCode: 1 } },
    }),
  );
  await act(async () =>
    fake.replyTo(
      "agents.list",
      result({
        agents: [{ ...target, state: "outdated", setup: { ...sampleSetup, signIn: null } }],
      }),
    ),
  );
  expect(screen.getByText("Command: Failed (exit code 1)")).toBeTruthy();
  expect(screen.getByText("Future: Needs an update")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /^Sign in / })).toBeNull();
});

test("another connection can watch an install and sees only status for a sign-in", async () => {
  const { user, fake, run, output } = await pageWith(asking);
  await act(async () =>
    fake.replyTo("agents.setupRuns", result({ runs: [{ ...run, text: "kept" }] })),
  );
  await user.click(button("Installing…"));
  output(" live");
  expect(screen.getByText("kept live")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
  expect(screen.queryByLabelText("Type into Future")).toBeNull();
  await user.keyboard("{Escape}");
  act(() =>
    fake.emit({
      kind: "event",
      connection: 1,
      name: "agents.setupChanged",
      data: { run: { ...run, state: "succeeded", check: "signed-out", ended: 7 } },
    }),
  );
  await act(async () => fake.replyTo("agents.list", result({ agents: [target] })));
  const login = { ...run, id: crypto.randomUUID(), action: "signIn" as const };
  act(() =>
    fake.emit({ kind: "event", connection: 1, name: "agents.setupChanged", data: { run: login } }),
  );
  await user.click(button("Signing in…"));
  expect(screen.getByText("Signing in on another window or device.")).toBeTruthy();
  expect(screen.queryByRole("region")).toBeNull();
  expect(screen.queryByRole("link")).toBeNull();
  expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
  expect(screen.queryByLabelText("Type into Future")).toBeNull();
  await user.keyboard("{Escape}");
  expect(fake.waiting()).toEqual([]);
});

function changed(fake: Awaited<ReturnType<typeof pageWith>>["fake"], run: SetupRun) {
  act(() =>
    fake.emit({ kind: "event", connection: 1, name: "agents.setupChanged", data: { run } }),
  );
}
const cancel = () => button("Cancel the install of Future");
const details = () => screen.getByText("Details").closest("details")!;

test("one press installs in the row, with the output only in the closed details, until the agent is there", async () => {
  const { fake, run, output } = await begin(missing);
  expect(screen.getByRole("status").textContent).toBe("Installing…");
  expect(cancel().disabled).toBe(true);
  await act(async () => fake.replyTo("agents.setupStart", result({ run })));
  output("working");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(details().open).toBe(false);
  expect(details().textContent).toContain("sample install");
  expect(details().textContent).toContain("working");
  expect(document.activeElement).toBe(cancel());
  changed(fake, { ...run, state: "succeeded", check: "signed-out", ended: 9, exitCode: 0 });
  expect(screen.getByRole("status").textContent).toBe("Installing…");
  expect(cancel().disabled).toBe(true);
  await act(async () => fake.replyTo("agents.list", result({ agents: [target] })));
  expect(button("Sign in to Future")).toBeTruthy();
  expect(screen.queryByText("Details")).toBeNull();
});

const willRun = () => screen.queryByText("What will run")?.closest("details") ?? null;
const prepared: Agent = {
  ...missing,
  setup: {
    ...sampleSetup,
    install: { ...sampleSetup.install, preparation: "First gets a runtime from example.org." },
  },
};

test("the command of an install is there before it, closed, and reading and copying it asks nothing", async () => {
  const { fake, user } = await pageWith(prepared);
  await act(async () => fake.replyTo("agents.setupRuns", result({ runs: [] })));
  expect(willRun()?.open).toBe(false);
  expect(willRun()?.querySelector("summary")?.getAttribute("aria-label")).toBe(
    "What will run: Install Future",
  );
  const sent = fake.requests.length;
  const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  await user.click(screen.getByText("What will run"));
  expect(willRun()?.open).toBe(true);
  expect([...willRun()!.querySelectorAll("p")].map((each) => each.textContent)).toEqual([
    "First gets a runtime from example.org.",
    "sample install",
  ]);
  expect(screen.getByRole("link", { name: "Instructions for Future" })).toBeTruthy();
  await user.click(button("Copy"));
  expect(write).toHaveBeenCalledWith("sample install");
  await user.click(screen.getByText("What will run"));
  expect(willRun()?.open).toBe(false);
  expect(fake.requests).toHaveLength(sent);
});

test.each([true, false])(
  "What will run becomes Details and comes back after Cancel, and stays as it was (open %s)",
  async (open) => {
    const { fake, user, run, output } = await pageWith(prepared);
    await act(async () => fake.replyTo("agents.setupRuns", result({ runs: [] })));
    if (open) await user.click(screen.getByText("What will run"));
    const line = willRun();
    const isSame = (now: HTMLDetailsElement | null) => {
      expect(now).toBe(line);
      expect(now!.open).toBe(open);
      expect(screen.getAllByText("sample install")).toHaveLength(1);
      expect(screen.getAllByText("First gets a runtime from example.org.")).toHaveLength(1);
    };
    await user.click(button("Install Future"));
    expect(fake.requests[0]?.params).toStrictEqual({ agent: "future", action: "install" });
    expect(willRun()).toBeNull();
    isSame(details());
    await act(async () => fake.replyTo("agents.setupStart", result({ run })));
    output("working");
    isSame(details());
    expect(details().textContent).toContain("working");
    await user.click(cancel());
    await act(async () => fake.replyTo("agents.setupStop", result({})));
    changed(fake, { ...run, state: "stopped", check: "missing", ended: 9 });
    isSame(details());
    await act(async () => fake.replyTo("agents.list", result({ agents: [prepared] })));
    expect(screen.queryByText("Details")).toBeNull();
    isSame(willRun());
    expect(willRun()!.textContent).not.toContain("working");
  },
);

test("an agent that needs an update shows the command of the update", async () => {
  const install = { ...sampleSetup.install, command: "future update" };
  await pageWith({ ...missing, state: "outdated", setup: { ...sampleSetup, install } });
  expect(willRun()?.textContent).toContain("future update");
  expect(willRun()?.querySelector("summary")?.getAttribute("aria-label")).toBe(
    "What will run: Update Future",
  );
});

test("an older server's installer is shown too, and an agent in an unknown state where it can be installed", async () => {
  await pageWith({ ...asking, state: "unknown" });
  expect(button("Install Future").disabled).toBe(true);
  expect(willRun()?.textContent).toContain("sample install");
});

test.each<[string, Agent]>([
  ["is ready", { ...missing, state: "ready", message: null }],
  ["is signed out", target],
  [
    "has only documentation",
    {
      ...missing,
      setup: { install: { command: null, docs: "https://example.org/how" }, signIn: null },
    },
  ],
])("nothing will run for an agent that %s", async (_, agent) => {
  await pageWith(agent);
  expect(willRun()).toBeNull();
});

test("an installed agent whose sign-in is unknown offers Sign in in its row until it is ready", async () => {
  const installed = { ...target, state: "ready", message: null, signInUnknown: true } as const;
  const { fake, source } = await pageWith(installed);
  expect(screen.getByText("Installed")).toBeTruthy();
  expect(button("Sign in to Future")).toBeTruthy();
  act(() => listAgents(source, true));
  const { signInUnknown: _, ...ready } = installed;
  await act(async () => fake.replyTo("agents.list", result({ agents: [ready] })));
  expect(screen.getByText("Ready")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Sign in to Future" })).toBeNull();
});

test("Cancel stops an install, also one that another connection started", async () => {
  const { user, fake, run } = await pageWith(missing);
  await act(async () => fake.replyTo("agents.setupRuns", result({ runs: [run] })));
  await user.click(cancel());
  expect(fake.requests[0]?.params).toEqual({ run: run.id });
  expect(screen.getByRole("status").textContent).toBe("Stopping…");
  await act(async () => fake.replyTo("agents.setupStop", result({})));
  changed(fake, { ...run, state: "stopped", check: "missing", ended: 9 });
  await act(async () => fake.replyTo("agents.list", result({ agents: [missing] })));
  expect(button("Install Future")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("a failed install says why in the row, keeps its log closed, and tries again with one press", async () => {
  const { user, fake, run, output } = await begin(missing);
  await act(async () => fake.replyTo("agents.setupStart", result({ run })));
  output("unzip: not found");
  const reason = "Future needs unzip. Install it, then try again.";
  changed(fake, { ...run, state: "failed", check: "missing", ended: 9, exitCode: 1, reason });
  await act(async () => fake.replyTo("agents.list", result({ agents: [missing] })));
  expect(screen.getByRole("alert").textContent).toBe(reason);
  expect(details().open).toBe(false);
  expect(willRun()).toBeNull();
  const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  await user.click(screen.getByText("Details"));
  await user.click(button("Copy"));
  expect(write).toHaveBeenCalledWith("sample install\n\nunzip: not found");
  expect(screen.getByRole("link", { name: "Instructions for Future" }).getAttribute("href")).toBe(
    "https://example.org/install",
  );
  await user.click(button("Try again: Install Future"));
  expect(fake.requests[0]?.params).toStrictEqual({ agent: "future", action: "install" });
  expect(screen.queryByRole("alert")).toBeNull();
});

test("an app opened after a failure shows it too", async () => {
  const { fake, run } = await pageWith(missing);
  const failed = { ...run, state: "failed", check: "missing", ended: 9 } as const;
  await act(async () =>
    fake.replyTo(
      "agents.setupRuns",
      result({
        runs: [
          { ...failed, id: crypto.randomUUID(), reason: "Before.", log: "old" },
          { ...failed, reason: "No connection to example.org.", log: "could not resolve" },
        ],
      }),
    ),
  );
  expect(screen.getByRole("alert").textContent).toBe("No connection to example.org.");
  expect(details().textContent).toContain("could not resolve");
});

test("a second install waits in its row and names the agent it waits for", async () => {
  const { fake, user, run, source } = await pageWith(missing);
  const other: Agent = { ...missing, id: "other", name: "Other" };
  await act(async () =>
    fake.replyTo("agents.setupRuns", result({ runs: [{ ...run, agent: "other" }] })),
  );
  await user.click(button("Install Future"));
  const waiting = { ...run, id: crypto.randomUUID(), waiting: true as const };
  await act(async () => fake.replyTo("agents.setupStart", result({ run: waiting })));
  expect(screen.getByRole("status").textContent).toBe("Waiting…");
  act(() => listAgents(source, true, true));
  await act(async () => fake.replyTo("agents.list", result({ agents: [missing, other] })));
  expect(screen.getByText("Waiting for Other")).toBeTruthy();
  const { waiting: _waiting, ...started } = waiting;
  changed(fake, { ...run, agent: "other", state: "succeeded", check: "ready", ended: 7 });
  changed(fake, started);
  const row = within(screen.getByRole("button", { name: "Future" }).closest("li")!);
  expect(row.getByRole("status").textContent).toBe("Installing…");
});

test("a refused install says why in the row, without details, and can be tried again", async () => {
  const { user, fake, run } = await begin(missing);
  const message = "A session of Future is working. Wait for it to finish.";
  await act(async () =>
    fake.replyTo("agents.setupStart", { outcome: "error", code: "session_busy", message }),
  );
  expect(screen.getByRole("alert").textContent).toBe(message);
  expect(screen.queryByText("Details")).toBeNull();
  expect(willRun()?.textContent).toContain("sample install");
  await user.click(button("Try again: Install Future"));
  await act(async () => fake.replyTo("agents.setupStart", result({ run })));
  expect(screen.queryByRole("alert")).toBeNull();
});

test("an older server's installer may ask, so its install starts at once but keeps the field", async () => {
  const { fake, run } = await begin(asking);
  await act(async () => fake.replyTo("agents.setupStart", result({ run })));
  expect(screen.getByLabelText("Type into Future")).toBeTruthy();
});

test("an install elsewhere disables another install on an older server, and a busy refusal disables Start", async () => {
  const { fake, user, run } = await pageWith({
    ...asking,
    state: "unknown",
    setup: { ...oldSetup, install: asking.setup!.install },
  });
  const other = { ...run, agent: "other" };
  await act(async () => fake.replyTo("agents.setupRuns", result({ runs: [other] })));
  expect(button(/^Install /).disabled).toBe(true);
  expect(screen.getByTitle(/Wait for the other installation/)).toBeTruthy();
  expect(button(/^Sign in /).disabled).toBe(false);
  await user.click(button(/^Sign in /));
  await user.click(button("Start"));
  await act(async () =>
    fake.replyTo("agents.setupStart", {
      outcome: "error",
      code: "setup_busy",
      message: "Try later",
    }),
  );
  expect(screen.getByText("Try later")).toBeTruthy();
  expect(button("Start").disabled).toBe(true);
});

test("sign-in output is plain text whose link never opens itself, and closing during Stop keeps control and shows the server's refusal", async () => {
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  const activate = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  const { user, run, fake, output } = await begin(target);
  await act(async () => fake.replyTo("agents.setupStart", result({ run })));
  const markup = "<strong>plain</strong><a href='https://example.org'>text</a>";
  output(markup);
  const area = screen.getByRole("region", { name: "Setup output" });
  expect(area.textContent).toBe(markup);
  expect(area.querySelector("a,strong")).toBeNull();
  output("private", "https://example.org/private");
  expect(screen.getByRole("link", { name: "Open the sign-in page" })).toBeTruthy();
  expect(open).not.toHaveBeenCalled();
  expect(activate).not.toHaveBeenCalled();
  open.mockRestore();
  activate.mockRestore();

  await user.click(button("Stop"));
  await user.keyboard("{Escape}");
  await act(async () =>
    fake.replyTo("agents.setupStop", {
      outcome: "error",
      code: "invalid_params",
      message: "Rejected",
    }),
  );
  expect(screen.getByRole("alert").textContent).toContain("Rejected");
  expect(button("Stop").disabled).toBe(false);
  expect(screen.getByLabelText("Type into Future")).toBeTruthy();
});

const piAgent = {
  ...target,
  id: "pi",
  name: "Pi",
  setup: {
    install: null,
    signIn: {
      providerMethods: { canAdd: true, apiKeyCommand: "pi auth login <provider> --api-key" },
      provider: true,
      command: "pi auth login <provider> --no-browser",
      docs: null,
    },
  },
};
const futurePi = { ...piAgent, name: "Future", id: "future" };
const studio = { id: "studio", account: false, apiKey: true, removable: true };
async function piDialog(agent: Agent = piAgent) {
  const page = await pageWith(agent);
  await act(async () => page.fake.replyTo("agents.setupRuns", result({ runs: [] })));
  await page.user.click(button(/^Sign in /));
  await act(async () =>
    page.fake.replyTo(
      "agents.setupProviders",
      result({ providers: [studio, { ...studio, id: "first", account: true, removable: false }] }),
    ),
  );
  return page;
}
test("a key-only provider locks the input, prompts in the adapter's name, and keeps key failure guidance out of the output", async () => {
  const { user, fake, run } = await piDialog(futurePi);
  await user.click(screen.getByRole("combobox", { name: "Provider" }));
  await user.click(await screen.findByRole("option", { name: "studio" }));
  expect(screen.queryByLabelText("Account")).toBeNull();
  expect(screen.getByLabelText<HTMLInputElement>("API key").checked).toBe(true);
  expect(document.querySelector("pre")).toBeNull();
  await user.click(button("Start"));
  expect(fake.requests[0]?.params).toEqual({
    agent: "future",
    action: "signIn",
    provider: "studio",
    apiKey: true,
  });
  await act(async () => fake.replyTo("agents.setupStart", result({ run })));
  expect(screen.getByLabelText<HTMLInputElement>("Type into Future").type).toBe("password");
  expect(screen.queryByText("Hide what I type")).toBeNull();
  expect(screen.getByText(/Enter your API key when Future prompts you/)).toBeTruthy();
  act(() =>
    fake.emit({
      kind: "event",
      name: "agents.setupChanged",
      connection: 1,
      data: {
        run: {
          ...run,
          state: "failed",
          check: "signed-out",
          ended: 12,
          exitCode: 1,
          apiKeyFailed: true,
        },
      },
    }),
  );
  expect(screen.getByText(/API key sign-in failed. Check the provider and key/)).toBeTruthy();
  expect(screen.getByRole("region", { name: "Setup output" }).textContent).not.toContain(
    "API key sign-in failed",
  );
});
describe("a sign-in whose steps the server says", () => {
  const signIn = { command: "future login", docs: null, provider: false, steps: true as const };
  const guided: Agent = { ...target, setup: { install: null, signIn } };
  const requests = (fake: Awaited<ReturnType<typeof pageWith>>["fake"]) =>
    fake.requests.map(({ params }) => params);

  async function open(agent = guided) {
    const page = await pageWith(agent);
    await act(async () => page.fake.replyTo("agents.setupRuns", result({ runs: [] })));
    await page.user.click(button("Sign in to Future"));
    const step = (step: number, rest: Omit<SetupStep, "step">) =>
      act(() =>
        page.fake.emit({
          kind: "event",
          connection: 1,
          name: "agents.setupStep",
          data: { run: page.run.id, step, ...rest },
        }),
      );
    const end = (rest: Partial<SetupRun>) =>
      act(() =>
        page.fake.emit({
          kind: "event",
          connection: 1,
          name: "agents.setupChanged",
          data: { run: { ...page.run, ended: 9, exitCode: 0, ...rest } },
        }),
      );
    const started = () =>
      act(async () => page.fake.replyTo("agents.setupStart", result({ run: page.run })));
    return { ...page, step, end, started };
  }

  test("starts with one press, shows the page, the code and one field, and closes when it is done", async () => {
    const { user, fake, run, output, step, end, started } = await open();
    expect(requests(fake)).toEqual([{ agent: "future", action: "signIn" }]);
    step(1, { code: "ABCD-EFGH" });
    output("Open https://example.org/device", "https://example.org/device");
    await started();
    const dialog = within(screen.getByRole("dialog", { name: "Sign in to Future" }));
    expect(dialog.getByText("ABCD-EFGH")).toBeTruthy();
    expect(dialog.getByRole("link", { name: "Open the sign-in page" }).getAttribute("href")).toBe(
      "https://example.org/device",
    );
    const copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    await user.click(button("Copy"));
    expect(await dialog.findByRole("button", { name: "Copied" })).toBeTruthy();
    expect(copy).toHaveBeenCalledWith("ABCD-EFGH");
    expect(dialog.queryByRole("textbox")).toBeNull();
    expect(screen.getByText("Show details").closest("details")?.open).toBe(false);

    step(2, { ask: { kind: "line", question: "Paste code here", secret: true } });
    const field = dialog.getByLabelText<HTMLInputElement>("Paste code here");
    expect(field.type).toBe("password");
    expect(button("Continue").disabled).toBe(true);
    await user.type(field, "made-up{Enter}");
    expect(requests(fake)).toEqual([{ run: run.id, text: "made-up" }]);
    expect(field.value).toBe("");
    await act(async () => fake.replyTo("agents.setupInput", result({})));

    end({ state: "succeeded", check: "ready" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  test("a choice is buttons, and an answer names the question it is for", async () => {
    const { user, fake, run, step, started } = await open();
    await started();
    const ask = {
      kind: "choice" as const,
      question: "Select a method",
      options: ["Account", "Key"],
    };
    step(4, { ask });
    const group = within(screen.getByRole("group", { name: "Select a method" }));
    await user.click(group.getByRole("button", { name: "Key" }));
    expect(requests(fake)).toEqual([{ run: run.id, choice: 1, step: 4 }]);
    await act(async () => fake.replyTo("agents.setupInput", result({})));
    step(5, {
      ask: { kind: "line", question: "Domain (blank for none)", secret: false, optional: true },
    });
    expect(screen.queryByRole("group", { name: "Select a method" })).toBeNull();
    await user.click(button("Continue"));
    expect(requests(fake)).toEqual([{ run: run.id, key: "enter" }]);
  });

  test("an unknown question is answered in the details, also with a key or without Enter", async () => {
    const { user, fake, run, step, started } = await open();
    await started();
    step(1, { ask: { kind: "unknown" } });
    expect(screen.getByText(/Future asks for something else/)).toBeTruthy();
    await user.click(screen.getByText("Show details"));
    await user.click(button("Press tab"));
    expect(requests(fake)).toEqual([{ run: run.id, key: "tab" }]);
    await act(async () => fake.replyTo("agents.setupInput", result({})));
    await user.click(screen.getByRole("switch", { name: "Press Enter after it" }));
    await user.type(screen.getByLabelText("Type into Future"), "q{Enter}");
    expect(requests(fake)).toEqual([{ run: run.id, text: "q", raw: true }]);
  });

  test("a failure says what the agent said and tries again with one press, and Cancel stops and closes", async () => {
    const { user, fake, run, step, end, started } = await open();
    await started();
    step(1, { problem: "Invalid code." });
    end({ state: "failed", check: "signed-out", exitCode: 1 });
    expect(screen.getByRole("alert").textContent).toBe(
      "Signing in to Future did not work.Invalid code.",
    );
    await act(async () => {
      while (fake.waiting().includes("agents.list"))
        fake.replyTo("agents.list", result({ agents: [guided] }));
    });
    await user.click(button("Try again"));
    expect(fake.waiting()).toContain("agents.setupStart");
    const again = { ...run, id: crypto.randomUUID() };
    await act(async () => fake.replyTo("agents.setupStart", result({ run: again })));
    await user.click(button("Cancel"));
    expect(requests(fake)).toEqual([{ run: again.id }]);
    end({ id: again.id, state: "stopped", check: "signed-out", exitCode: null });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  test("a refused start says why and can be tried again", async () => {
    const { user, fake } = await open();
    await act(async () =>
      fake.replyTo("agents.setupStart", {
        outcome: "error",
        code: "session_busy",
        message: "A session of Future is working.",
      }),
    );
    expect(screen.getByRole("alert").textContent).toBe("A session of Future is working.");
    await user.click(button("Try again"));
    expect(requests(fake)).toEqual([{ agent: "future", action: "signIn" }]);
  });

  test("a provider is chosen first, from the common ones or by its name", async () => {
    const commonProviders = [{ id: "acme", name: "Acme" }];
    const { user, fake } = await open({
      ...guided,
      setup: {
        install: null,
        signIn: { ...signIn, command: "future login <provider>", provider: true, commonProviders },
      },
    });
    expect(fake.waiting()).toEqual([]);
    await user.type(screen.getByLabelText("Another provider"), "no spaces");
    expect(button("Continue").disabled).toBe(true);
    await user.click(button("Acme"));
    expect(requests(fake)).toEqual([{ agent: "future", action: "signIn", provider: "acme" }]);
  });

  test("a common provider of Pi signs in with an account when it has them, and else with a key", async () => {
    const { user, fake } = await piDialog({
      ...futurePi,
      setup: {
        install: null,
        signIn: {
          ...futurePi.setup.signIn,
          steps: true,
          commonProviders: [
            { id: "first", name: "First" },
            { id: "studio", name: "Studio" },
            { id: "gone", name: "Gone" },
          ],
        },
      },
    });
    expect(screen.queryByRole("button", { name: "Gone" })).toBeNull();
    await user.click(button("First"));
    expect(requests(fake)).toEqual([{ agent: "future", action: "signIn", provider: "first" }]);
    await act(async () =>
      fake.replyTo("agents.setupStart", {
        outcome: "error",
        code: "invalid_params",
        message: "Not now",
      }),
    );
    await user.click(button("Studio"));
    expect(requests(fake)).toContainEqual({
      agent: "future",
      action: "signIn",
      provider: "studio",
      apiKey: true,
    });
  });

  test("the common providers can be used when the list of all of them fails", async () => {
    const commonProviders = [
      { id: "acme", name: "Acme" },
      { id: "keyed", name: "Keyed", apiKey: true as const },
    ];
    const { user, fake } = await pageWith({
      ...futurePi,
      setup: {
        install: null,
        signIn: { ...futurePi.setup.signIn, steps: true, commonProviders },
      },
    });
    await act(async () => fake.replyTo("agents.setupRuns", result({ runs: [] })));
    await user.click(button(/^Sign in /));
    expect(screen.getByRole("combobox", { name: "Provider" }).textContent).toContain(
      "Loading providers…",
    );
    expect(button("Acme").matches(":disabled")).toBe(true);
    const failure = { outcome: "error", code: "internal", message: "No list" } as const;
    await act(async () => fake.replyTo("agents.setupProviders", failure));
    expect(screen.getByRole("alert").textContent).toBe("No list");
    await user.click(button("Keyed"));
    expect(requests(fake)).toEqual([
      { agent: "future", action: "signIn", provider: "keyed", apiKey: true },
    ]);
    await act(async () => fake.replyTo("agents.setupStart", failure));
    await user.click(button("Acme"));
    expect(requests(fake)).toEqual([{ agent: "future", action: "signIn", provider: "acme" }]);
  });
});

test("Pi defaults to account login when available, and adding a provider starts key login immediately", async () => {
  const { user, fake } = await piDialog();
  expect(screen.queryByText(/Pi's own sign-in/)).toBeNull();
  expect(document.querySelector("pre")).toBeNull();
  await user.click(screen.getByRole("combobox", { name: "Provider" }));
  await user.click(await screen.findByRole("option", { name: "first" }));
  expect(screen.getByLabelText<HTMLInputElement>("Account").checked).toBe(true);
  expect(screen.queryByText("Remove provider")).toBeNull();
  await user.click(button("Add a provider"));
  for (const [field, text] of [
    [screen.getByLabelText("Provider ID"), "local"],
    [screen.getByLabelText("Address"), "http://localhost:9000"],
    [screen.getByLabelText(/Model IDs/), "a, b"],
  ] as const) {
    await user.click(field);
    await user.paste(text);
  }
  await user.click(button("Add and sign in with API key"));
  expect(fake.requests[0]?.params).toEqual({
    agent: "pi",
    action: "add",
    provider: {
      id: "local",
      baseUrl: "http://localhost:9000",
      api: "openai-completions",
      models: ["a", "b"],
    },
  });
  await act(async () =>
    fake.replyTo("agents.setupProviders", result({ providers: [{ ...studio, id: "local" }] })),
  );
  expect(fake.requests[0]?.params).toEqual({
    agent: "pi",
    action: "signIn",
    provider: "local",
    apiKey: true,
  });
});

test("removal asks in the adapter's name and clears the selected provider", async () => {
  const { user, fake } = await piDialog(futurePi);
  await user.click(screen.getByRole("combobox", { name: "Provider" }));
  await user.click(await screen.findByRole("option", { name: "studio" }));
  await user.click(button("Remove provider"));
  expect(screen.getByText("Sign out of studio and remove its models from Future?")).toBeTruthy();
  expect(button("Start").disabled).toBe(true);
  await user.click(button("Sign out and remove"));
  expect(fake.requests[0]?.params).toEqual({ agent: "future", action: "remove", id: "studio" });
  await act(async () => fake.replyTo("agents.setupProviders", result({ providers: [] })));
  expect(screen.queryByText("Remove provider")).toBeNull();
  expect(button("Start").disabled).toBe(true);
});

describe("an agent's settings and models", () => {
  const readyAgent = (id: string, name: string): Agent => ({
    id,
    name,
    state: "ready",
    version: null,
    message: null,
    modes: [{ mode: "ask", enforcedBy: "agent" }],
    capabilities: { ...noCapabilities, models: true, steer: true, sideChat: true },
  });
  const model = (id: string, name: string, isDefault = false): Model => ({
    id,
    name,
    description: null,
    isDefault,
    levels: [],
  });

  function app(
    newSessionAgent: typeof sampleSettings.newSessionAgent = null,
    agentPreferences: typeof sampleSettings.agentPreferences = {},
    initialSessions: ReturnType<typeof session>[] = [],
    extraModels: Model[] = [],
  ) {
    const source = createMockSource(
      {
        projects: [project("p1", "alpha")],
        sessions: initialSessions,
        settings: { ...sampleSettings, newSessionAgent, agentPreferences },
      },
      {
        agents: [readyAgent("claudecode", "Claude Code"), readyAgent("codex", "Codex")],
        models: {
          claudecode: [model("opus", "Opus", true), model("sonnet", "Sonnet")],
          codex: [model("large", "Large", true), model("small", "Small"), ...extraModels],
        },
      },
    );
    return {
      start: vi.spyOn(source, "startSession"),
      update: vi.spyOn(source, "updateSettings"),
      ...renderApp({ source }),
    };
  }

  type Page = ReturnType<typeof within>;

  async function codexDetail(user: ReturnType<typeof app>["user"]) {
    act(() => openSettings("agents"));
    const page = within(await screen.findByRole("group", { name: "Agents" }));
    await user.click(await page.findByRole("button", { name: "Codex" }));
    await page.findByRole("switch", { name: "Show Small in the picker" });
    return page;
  }

  async function turnOff(user: ReturnType<typeof app>["user"], page: Page) {
    await user.click(page.getByRole("button", { name: "Actions for Codex" }));
    await user.click(await screen.findByRole("menuitem", { name: "Turn off" }));
  }

  async function fill(user: ReturnType<typeof app>["user"], field: HTMLElement, text: string) {
    await user.click(field);
    await user.paste(text);
  }

  const popup = () => within(screen.getByRole("dialog", { name: "Agent and model" }));

  async function pickerOutsideSettings(user: ReturnType<typeof app>["user"]) {
    act(() => closeSettings());
    await user.click(await screen.findByRole("button", { name: /^Agent and model, / }));
    return popup();
  }

  test("the list says how many models an agent has, and how many are shown once one is hidden", async () => {
    const { user } = app();
    act(() => openSettings("agents"));
    const page = within(await screen.findByRole("group", { name: "Agents" }));
    const codex = within(await page.findByRole("group", { name: "Codex" }));
    await codex.findByText(/\b2 models$/);
    await codexDetail(user);
    await user.click(page.getByRole("switch", { name: "Show Small in the picker" }));
    await user.click(page.getByRole("button", { name: "Back to agents" }));
    await page.findByText(/1 of 2 models shown/);
  });

  test("quick replies start off for Codex and can be enabled independently", async () => {
    const { user, source } = app();
    const page = await codexDetail(user);
    const toggle = page.getByRole("switch", { name: "Quick replies while it works" });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(page.getByText(/Codex and Pi read the whole conversation/)).toBeTruthy();
    await user.click(toggle);
    await waitFor(() => expect(source.getState()?.settings?.quickReplies).toEqual({ codex: true }));
  });

  test("usage outside Whaleshark is off until it is allowed, and turning it off is a no", async () => {
    const { user, source } = app();
    await act(async () => void source.updateSettings({ usageSources: { pi: true } }));
    const asked = vi.spyOn(source, "usageSources");
    asked.mockResolvedValue(ok([{ agent: "codex", name: "Codex", history: true, limits: false }]));
    const page = await codexDetail(user);
    const toggle = await page.findByRole("switch", { name: "Usage outside Whaleshark" });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(
      page.getByText(
        "Reads the conversations that Codex saved by itself. Sessions in Whaleshark always count.",
      ),
    ).toBeTruthy();
    const update = vi.spyOn(source, "updateSettings").mockClear();
    await user.click(toggle);
    await user.click(toggle);
    expect(update.mock.calls).toEqual(
      [true, false].map((codex) => [
        { usageSources: { pi: true, codex }, changed: { usageSources: ["codex"] } },
      ]),
    );
  });

  test("there is no switch for an agent with nothing to read, or with an older server", async () => {
    const { user, source } = app();
    vi.spyOn(source, "usageSources").mockResolvedValue(ok([]));
    const page = await codexDetail(user);
    await page.findByRole("switch", { name: "Quick replies while it works" });
    expect(page.queryByRole("switch", { name: "Usage outside Whaleshark" })).toBeNull();
  });

  test.each([
    [true, true],
    [true, false],
    [false, true],
    [false, false],
  ])("groups only the available switches (quick replies %s, usage %s)", async (quick, usage) => {
    const agent = {
      ...target,
      capabilities: { ...noCapabilities, sideChat: true, steer: quick },
    };
    const source = createMockSource(
      { projects: [], sessions: [] },
      {
        agents: [agent],
        usageSources: usage
          ? [{ agent: agent.id, name: agent.name, history: true, limits: false }]
          : [],
      },
    );
    render(
      <SourceProvider source={source}>
        <AgentsPage />
      </SourceProvider>,
    );
    act(() => openAgentSettings(agent.id, undefined));
    const detail = (await screen.findByText("Future offers no choice of model.")).parentElement!;
    const switches = within(detail);
    if (usage) await switches.findByRole("switch", { name: "Usage outside Whaleshark" });
    const rows = [
      switches.queryByRole("switch", { name: "Quick replies while it works" }),
      switches.queryByRole("switch", { name: "Usage outside Whaleshark" }),
    ];
    expect(rows.map(Boolean)).toEqual([quick, usage]);
    const groups = detail.querySelectorAll(":scope > section");
    expect(groups).toHaveLength(quick || usage ? 1 : 0);
    for (const row of rows) {
      if (!row) continue;
      expect(row.closest("section")).toBe(groups[0]);
      expect(row.closest("[data-setting-name]")?.parentElement?.classList.contains("-mx-3.5")).toBe(
        true,
      );
    }
  });

  const startsWithClaude = {
    agent: "claudecode",
    model: "sonnet",
    thinkingLevel: null,
    fast: false,
  };

  test("a turned-off agent leaves the picker", async () => {
    const { user } = app(startsWithClaude);
    const page = await codexDetail(user);
    await turnOff(user, page);
    await page.findByText(/Turned off/);
    const picker = await pickerOutsideSettings(user);
    expect(picker.queryByRole("button", { name: "Codex" })).toBeNull();
    expect(picker.getByRole("button", { name: "Claude Code" })).toBeTruthy();
  });

  test("a turned-off agent is in the picker again once it is turned on", async () => {
    const { user, source } = app(startsWithClaude);
    const models = await codexDetail(user);
    await turnOff(user, models);
    await user.click(await models.findByRole("button", { name: "Turn on" }));
    expect(models.getByText("2 models")).toBeTruthy();
    expect(source.getState()?.settings?.agentPreferences).toEqual({});
    const picker = await pickerOutsideSettings(user);
    expect(picker.getByRole("button", { name: "Codex" })).toBeTruthy();
  });

  test("a hidden model is not in the picker", async () => {
    const { user } = app(startsWithClaude, { codex: { hidden: ["small"] } });
    const picker = await pickerOutsideSettings(user);
    await user.click(await picker.findByRole("button", { name: "Codex" }));
    expect(await picker.findByRole("button", { name: /^Large/ })).toBeTruthy();
    expect(picker.queryByRole("button", { name: /^Small/ })).toBeNull();
  });

  test("dragging a model row changes the saved order", async () => {
    const { user, source } = app(startsWithClaude);
    const models = await codexDetail(user);
    const small = models.getByText("Small").closest("li")!;
    const large = models.getByText("Large").closest("li")!;
    const drag = { dataTransfer: { types: [], items: [], files: [] } };
    expect(small.draggable).toBe(true);
    fireEvent.dragStart(small, drag);
    expect(fireEvent.dragOver(large, drag)).toBe(false);
    fireEvent.drop(large, drag);
    fireEvent.dragEnd(small, drag);
    await waitFor(() =>
      expect(source.getState()?.settings?.agentPreferences?.codex?.order).toEqual([
        "small",
        "large",
      ]),
    );
    expect(small.nextElementSibling).toBe(large);
  });

  test("a model that was hidden comes back in its saved place", async () => {
    const { user, update, source } = app(startsWithClaude);
    const models = await codexDetail(user);
    const large = models.getByText("Large").closest("li")!;
    expect(within(large).getByText("Default")).toBeTruthy();
    await user.click(models.getByRole("switch", { name: "Show Small in the picker" }));
    expect(update).toHaveBeenLastCalledWith({
      agentPreferences: { codex: { hidden: ["small"] } },
      changed: { agentPreferences: ["codex/hidden"] },
    });
    await models.findByText("1 of 2 shown");
    await user.click(models.getByRole("button", { name: "Actions for Small" }));
    await user.click(await screen.findByRole("menuitem", { name: "Move up" }));
    await waitFor(() =>
      expect(source.getState()?.settings?.agentPreferences).toEqual({
        codex: { hidden: ["small"], order: ["small", "large"] },
      }),
    );
    await user.click(models.getByRole("button", { name: "Show all, Models" }));
    const picker = await pickerOutsideSettings(user);
    await user.click(picker.getByRole("button", { name: "Codex" }));
    const rows = picker
      .getAllByRole("button", { name: /^(Small|Large)/ })
      .map((row) => row.textContent);
    expect(rows).toEqual([expect.stringMatching(/^Small/), expect.stringMatching(/^Large/)]);
  });

  test("the agent that new sessions start with cannot be turned off", async () => {
    const { user } = app(startsWithClaude);
    act(() => openSettings("agents"));
    const agents = within(await screen.findByRole("group", { name: "Agents" }));
    await user.click(await agents.findByRole("button", { name: "Claude Code" }));
    await user.click(agents.getByRole("button", { name: "Actions for Claude Code" }));
    const off = await screen.findByRole("menuitem", { name: /^Turn off/ });
    expect(off.getAttribute("aria-disabled")).toBe("true");
    expect(off.textContent).toContain("New sessions start with it.");
  });

  test("the agent and a partly typed model id survive a visit to a session", async () => {
    const { user, update } = app(null, {}, [session("a", { title: "Alpha" })]);
    const page = await codexDetail(user);
    const label = "Model id for Codex";
    await fill(user, page.getByRole("textbox", { name: label }), "not-finished");
    await user.click(button(/^Alpha,/));
    expect(screen.queryByRole("textbox", { name: label })).toBeNull();
    await user.keyboard("{Control>},{/Control}");
    expect(await screen.findByRole("textbox", { name: label })).toHaveProperty(
      "value",
      "not-finished",
    );
    expect(update).not.toHaveBeenCalled();
  });

  test("a refused model keeps its id and name for retry", async () => {
    const { user, update } = app();
    const page = await codexDetail(user);
    update.mockResolvedValueOnce(failed("Cannot save."));
    await fill(user, page.getByLabelText("Model id for Codex"), "fresh-1");
    await fill(user, page.getByLabelText("Display name, optional"), "Fresh");
    await user.click(button("Add"));
    await page.findByText("Cannot save.");
    expect(page.getByLabelText("Model id for Codex")).toHaveProperty("value", "fresh-1");
    expect(page.getByLabelText("Display name, optional")).toHaveProperty("value", "Fresh");
    await user.click(button("Add"));
    await page.findByRole("switch", { name: "Show Fresh in the picker" });
    expect(page.getByLabelText("Model id for Codex")).toHaveProperty("value", "");
  });

  test("an added id now listed can be removed but not renamed", async () => {
    const { user, source } = app(null, { codex: { added: [{ id: "small" }, { id: "mine" }] } });
    const page = await codexDetail(user);
    await user.click(await page.findByRole("button", { name: "Actions for Small" }));
    const remove = await screen.findByRole("menuitem", { name: "Remove" });
    expect(screen.queryByRole("menuitem", { name: "Rename" })).toBeNull();
    await user.click(remove);
    await waitFor(() =>
      expect(source.getState()?.settings?.agentPreferences?.codex?.added).toEqual([{ id: "mine" }]),
    );
  });

  test("a refused model rename keeps the new name", async () => {
    const { user, update } = app(null, { codex: { added: [{ id: "mine" }] } });
    const page = await codexDetail(user);
    await user.click(await page.findByRole("button", { name: "Actions for mine" }));
    await user.click(await screen.findByRole("menuitem", { name: "Rename" }));
    await fill(user, page.getByLabelText("Name of mine"), "Fresh");
    update.mockResolvedValueOnce(failed("Cannot save."));
    await user.click(button("Save"));
    await page.findByText("Cannot save.");
    expect(page.queryByDisplayValue("Fresh")).toBeTruthy();
  });

  test("an added model in a full list shows as added and starts a session", async () => {
    const extra = Array.from({ length: maxModels - 2 }, (_, i) => model(`m${i}`, `Model ${i}`));
    const { user, source, start } = app(startsWithClaude, {}, [], extra);
    const detail = await codexDetail(user);
    await fill(user, detail.getByRole("textbox", { name: "Model id for Codex" }), "fresh-1");
    await fill(user, detail.getByRole("textbox", { name: "Display name, optional" }), "Fresh");
    await user.click(detail.getByRole("button", { name: "Add" }));
    await waitFor(() =>
      expect(source.getState()?.settings?.agentPreferences?.codex?.added).toEqual([
        { id: "fresh-1", name: "Fresh" },
      ]),
    );
    await detail.findByRole("switch", { name: "Show Fresh in the picker" });
    expect(detail.getByText("Added")).toBeTruthy();
    const picker = await pickerOutsideSettings(user);
    await user.click(picker.getByRole("button", { name: "Codex" }));
    await user.click(picker.getByRole("button", { name: /^Fresh/ }));
    await fill(user, screen.getByRole("textbox", { name: "Message" }), "hello");
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(start).toHaveBeenCalled());
    expect(start.mock.calls[0]![0]).toMatchObject({ agent: "codex", model: "fresh-1" });
    expect(await start.mock.results[0]!.value).toMatchObject({ outcome: "started" });
  });

  async function openVariables(user: ReturnType<typeof app>["user"]) {
    const page = await codexDetail(user);
    const advanced = page.getByText("Advanced").closest("details")!;
    expect(advanced.open).toBe(false);
    await user.click(page.getByText("Advanced"));
    const variables = within(page.getByRole("region", { name: "Environment variables" }));
    const add = async () => {
      await user.click(variables.getByRole("button", { name: "Add variable" }));
      return within(variables.getByRole("form", { name: "New variable" }));
    };
    return { page, variables, add };
  }

  test("a refused launch keeps literal arguments, validates the command and cancels back to the saved program", async () => {
    const { user, source } = app();
    const save = vi
      .spyOn(source, "setLaunch")
      .mockResolvedValueOnce(failed("Program unavailable."));
    const { page } = await openVariables(user);
    const region = within(await page.findByRole("region", { name: "Launch settings" }));
    const command = region.getByLabelText<HTMLInputElement>("Command");
    expect(command.placeholder).toBe("codex");
    const press = (name: string) => user.click(region.getByRole("button", { name }));
    await fill(user, command, "../custom");
    expect(region.getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled).toBe(true);
    fireEvent.change(command, { target: { value: "/opt/custom" } });
    await press("Add argument");
    await fill(user, region.getByLabelText("Argument 1"), "  'one two'  ");
    await press("Save");
    await region.findByText("Program unavailable.");
    expect(save).toHaveBeenCalledWith({
      agent: "codex",
      command: "/opt/custom",
      args: ["  'one two'  "],
    });
    expect(command.value).toBe("/opt/custom");
    await press("Save");
    await press("Reset to defaults");
    expect(command.value).toBe("");
    await press("Cancel");
    expect(command.value).toBe("/opt/custom");
  });

  test("the folder edits one plain variable and leaves a saved secret alone", async () => {
    const { user, update } = app(null, { codex: { env: [{ name: "CODEX_HOME", value: "/old" }] } });
    const { page, add } = await openVariables(user);
    const folder = page.getByLabelText<HTMLInputElement>("Settings folder");
    expect(folder.value).toBe("/old");
    fireEvent.change(folder, { target: { value: "/other folder" } });
    await user.click(page.getByRole("button", { name: "Save folder" }));
    expect(update).toHaveBeenCalledWith({
      agentPreferences: { codex: { env: [{ name: "CODEX_HOME", value: "/other folder" }] } },
      changed: { agentPreferences: ["codex/env/CODEX_HOME"] },
    });
    const form = await add();
    await fill(user, form.getByLabelText("Name"), "CODEX_HOME");
    expect(form.getByRole("alert").textContent).toContain("already set");
  });

  test("a secret folder can only be replaced through an empty password field", async () => {
    const { user } = app(null, { codex: { env: [{ name: "CODEX_HOME", secret: true }] } });
    const { page, variables } = await openVariables(user);
    expect(page.queryByLabelText("Settings folder")).toBeNull();
    await user.click(variables.getByRole("button", { name: "Replace CODEX_HOME" }));
    const field = variables.getByLabelText<HTMLInputElement>("Secret value");
    expect([field.type, field.value]).toEqual(["password", ""]);
  });

  test("a draft variable belongs only to the agent that opened it", async () => {
    const { user } = app();
    const form = await (await openVariables(user)).add();
    await fill(user, form.getByLabelText("Name"), "REGION");
    await user.click(form.getByRole("switch", { name: "Secret" }));
    await fill(user, form.getByLabelText("Value"), "north");
    await user.keyboard("{Escape}");
    act(() => openAgentSettings("claudecode", undefined));
    await screen.findByRole("switch", { name: "Show Opus in the picker" });
    expect(screen.queryByDisplayValue("north")).toBeNull();
  });

  test("Advanced is closed at first, keeps a refused variable in its form with the reason, checks the agent again after a save, and keeps a plain variable in full", async () => {
    const { user, update, source } = app();
    update.mockResolvedValueOnce(failed("The server refused the variable."));
    const list = vi.spyOn(source, "listAgents");
    const models = vi.spyOn(source, "listModels");
    const { variables, add } = await openVariables(user);
    const form = await add();
    await fill(user, form.getByRole("textbox", { name: "Name" }), "REGION");
    await user.click(form.getByRole("switch", { name: "Secret" }));
    await fill(user, form.getByRole("textbox", { name: "Value" }), "eu west");
    await user.click(form.getByRole("button", { name: "Save" }));
    expect((await variables.findByRole("alert")).textContent).toBe(
      "The server refused the variable.",
    );
    expect(variables.getByRole("form", { name: "New variable" })).toBeTruthy();
    await user.click(form.getByRole("button", { name: "Save" }));
    expect(update).toHaveBeenLastCalledWith({
      agentPreferences: { codex: { env: [{ name: "REGION", value: "eu west" }] } },
      changed: { agentPreferences: ["codex/env/REGION"] },
    });
    await variables.findByText("eu west");
    await waitFor(() => expect(list).toHaveBeenCalledWith(true));
    expect(models).toHaveBeenCalledWith("codex");
  });

  test("renaming an agent variable as a secret only removes the original during cleanup", async () => {
    const { user, update } = app(null, { codex: { env: [{ name: "OLD", value: "plain" }] } });
    const { variables } = await openVariables(user);
    fireEvent.click(variables.getByRole("switch", { name: "OLD is secret" }));
    fireEvent.change(variables.getByLabelText("Name"), { target: { value: "NEW" } });
    fireEvent.click(variables.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(update).toHaveBeenCalled());
    expect(update).toHaveBeenLastCalledWith({
      agentPreferences: { codex: { env: [{ name: "NEW", secret: true }] } },
      changed: { agentPreferences: ["codex/env/OLD"] },
    });
  });

  test("a secret variable is kept by its name only, and stays when a plain one is removed", async () => {
    const { user, source } = app(null, { codex: { env: [{ name: "REGION", value: "eu west" }] } });
    const setSecret = vi.spyOn(source, "setAgentSecret");
    const { page, variables, add } = await openVariables(user);
    expect(variables.getByText("eu west")).toBeTruthy();
    const form = await add();
    await fill(user, form.getByRole("textbox", { name: "Name" }), "SERVICE_TOKEN");
    expect(form.getByLabelText<HTMLInputElement>("Secret value").type).toBe("password");
    await fill(user, form.getByLabelText("Secret value"), "abc-token");
    await user.click(form.getByRole("button", { name: "Save" }));
    expect(setSecret).toHaveBeenLastCalledWith("codex", "SERVICE_TOKEN", "abc-token");
    await variables.findByText("Saved");
    expect(page.queryByText(/abc-token/)).toBeNull();
    expect(variables.getByRole("button", { name: "Replace SERVICE_TOKEN" })).toBeTruthy();

    await user.click(variables.getByRole("button", { name: "Remove REGION" }));
    await waitFor(() =>
      expect(
        source.getState()?.settings?.agentPreferences?.codex?.env?.map(({ name }) => name),
      ).toEqual(["SERVICE_TOKEN"]),
    );
  });
});

describe("the models of an agent", () => {
  const model = (id: string, name: string, provider?: string, isDefault = false): Model => ({
    id,
    name,
    description: null,
    isDefault,
    levels: [],
    ...(provider && { provider }),
  });
  const some = [
    model("anthropic/opus", "Claude Opus", "Anthropic", true),
    model("anthropic/haiku", "Claude Haiku", "Anthropic"),
    model("openai/large", "GPT Large", "OpenAI"),
    model("openai/small", "GPT Small", "OpenAI"),
    model("openrouter/kimi", "Kimi", "OpenRouter"),
    model("openrouter/glm", "GLM", "OpenRouter"),
  ];
  const agent: Agent = {
    id: "opencode",
    name: "OpenCode",
    state: "ready",
    version: "1.4.2",
    message: null,
    modes: null,
    capabilities: { ...noCapabilities, models: true },
  };

  async function start(models: Model[] = some) {
    const source = createMockSource(
      { projects: [], sessions: [], settings: { ...sampleSettings, newSessionAgent: null } },
      { agents: [agent], models: { opencode: models } },
    );
    const { user } = renderApp({ source });
    act(() => openAgentSettings("opencode", undefined));
    await screen.findByRole("switch", { name: `Show ${models[0]!.name} in the picker` });
    const shown = () =>
      screen
        .queryAllByRole("switch", { name: /in the picker$/ })
        .map((each) => each.getAttribute("aria-label")!.replace(/^Show | in the picker$/g, ""));
    const hidden = () => source.getState()?.settings?.agentPreferences?.opencode?.hidden ?? [];
    return { user, source, shown, hidden };
  }

  test("Escape clears a model search before it closes Settings", async () => {
    const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(600);
    onTestFinished(() => width.mockRestore());
    const { user, shown } = await start();
    const search = screen.getByRole("searchbox", { name: /^Search the models/ });
    await user.type(search, "nothing");
    expect(shown()).toEqual([]);
    await user.keyboard("{Escape}");
    expect(shown()).toHaveLength(some.length);
    expect(search).toHaveProperty("value", "");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("searchbox", { name: /^Search the models/ })).toBeNull();
  });

  test("are found by a word, by provider, and by being shown or starred, and stay in place when that changes", async () => {
    const { user, shown } = await start();
    const search = screen.getByRole("searchbox", { name: "Search the models of OpenCode" });
    await user.type(search, "claude");
    expect(shown()).toEqual(["Claude Opus", "Claude Haiku"]);
    await user.type(search, " nothing");
    expect(screen.getByText("No model matches.")).toBeTruthy();
    await user.clear(search);
    await user.click(screen.getByRole("combobox", { name: "Provider" }));
    await user.click(await screen.findByRole("option", { name: "OpenAI" }));
    expect(shown()).toEqual(["GPT Large", "GPT Small"]);
    await user.click(screen.getByRole("button", { name: "Favorite GPT Small" }));
    await user.click(screen.getByRole("button", { name: "Starred" }));
    expect(shown()).toEqual(["GPT Small"]);
    await user.click(screen.getByRole("button", { name: "Shown" }));
    await user.click(screen.getByRole("switch", { name: "Show GPT Large in the picker" }));
    await screen.findByText("1 of 2 shown");
    expect(shown()).toEqual(["GPT Large", "GPT Small"]);
    await user.click(screen.getByRole("button", { name: "All" }));
    await user.click(screen.getByRole("button", { name: "Shown" }));
    expect(shown()).toEqual(["GPT Small"]);
  });

  test("Undo expires when another window changes model visibility", async () => {
    const { user, source, hidden } = await start();
    await user.click(button("Hide all, Anthropic"));
    await screen.findByRole("button", { name: "Undo" });
    act(() => closeSettings());
    await act(async () => {
      await source.updateSettings({
        agentPreferences: { opencode: { hidden: [...hidden(), "openai/small"] } },
      });
    });
    act(() => openAgentSettings("opencode", undefined));
    await screen.findByRole("switch", { name: "Show GPT Small in the picker", checked: false });
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });

  test("Hide all takes what the search leaves, keeps the one new sessions start with and says so, and can be undone", async () => {
    const { user, hidden } = await start();
    await user.click(screen.getByRole("button", { name: "Hide all, Anthropic" }));
    expect(
      await screen.findByText("1 hidden. Claude Opus stays: new sessions start with it."),
    ).toBeTruthy();
    expect(hidden()).toEqual(["anthropic/haiku"]);
    await user.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(hidden()).toEqual([]));
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    await user.type(screen.getByRole("searchbox", { name: /^Search the models/ }), "kimi");
    await user.click(screen.getByRole("button", { name: "Hide all, OpenRouter" }));
    await screen.findByText("1 hidden.");
    expect(hidden()).toEqual(["openrouter/kimi"]);
  });

  test("after Hide all everywhere, a few can be shown again, new ones stay off, and Show all takes that back", async () => {
    const { user, source } = await start();
    const only = () => source.getState()?.settings?.onlyModels?.opencode;
    expect(screen.getByText(/New ones start switched on\.$/)).toBeTruthy();
    for (const name of ["Anthropic", "OpenAI", "OpenRouter"])
      await user.click(await screen.findByRole("button", { name: "Hide all, " + name }));
    await screen.findByText(/New ones start switched off\.$/);
    expect(only()).toEqual(["anthropic/opus"]);
    await user.click(screen.getByRole("button", { name: "Undo" }));
    await screen.findByText(/New ones start switched on\.$/);
    expect(only()).toBeUndefined();
    await user.click(screen.getByRole("button", { name: "Hide all, OpenRouter" }));
    await screen.findByText(/New ones start switched off\.$/);
    await user.click(screen.getByRole("switch", { name: "Show Kimi in the picker" }));
    await waitFor(() => expect(only()).toEqual(["anthropic/opus", "openrouter/kimi"]));
    for (const name of ["Anthropic", "OpenAI", "OpenRouter"])
      await user.click(await screen.findByRole("button", { name: "Show all, " + name }));
    await screen.findByText(/New ones start switched on\.$/);
    expect(only()).toBeUndefined();
  });

  test("a model that new sessions start with is not switched off without a word", async () => {
    const { user } = await start();
    await user.click(screen.getByRole("switch", { name: "Show Claude Opus in the picker" }));
    await screen.findByText("Claude Opus is switched off, but new sessions start with it.");
  });

  test("a long list shows the first of each provider until the rest is asked for, and a search looks through all", async () => {
    const many = Array.from({ length: 60 }, (_, i) =>
      model("p/m" + i, "Model " + i, i % 2 ? "Odd" : "Even"),
    );
    const { user, shown } = await start(many);
    expect(shown()).toHaveLength(20);
    await user.click(screen.getByRole("button", { name: "20 more from Odd" }));
    expect(shown()).toHaveLength(40);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Favorite Model 21" }));
    await user.type(screen.getByRole("searchbox", { name: /^Search the models/ }), "58");
    expect(shown()).toEqual(["Model 58"]);
  });
});

describe("the agents of several computers", () => {
  const long = "a computer with a name that is much too long for a small tab";

  async function start({
    away = false,
    remoteFirst = false,
    limits = false,
    launch = false,
    custom = false,
    remoteFeatures = [] as string[],
    updates = false,
    checks = false,
    both = false,
    own = false,
    different = false,
    remoteSettings = {} as Partial<MachineSettings>,
    everySettings = {} as Partial<MachineSettings>,
    size = {},
  } = {}) {
    const local = localSummary(
      connectedState(
        1,
        "1",
        both
          ? [
              "agent-updates",
              "quick-replies",
              "changed-quick-replies",
              ...(launch ? ["agent-launch"] : []),
              ...(checks ? ["agent-update-checks"] : []),
            ]
          : limits
            ? ["custom-limits"]
            : ["custom-acp"],
      ),
      {
        name: "desk",
      },
    );
    const state = away
      ? ({ ...onLocal, state: "not-running", connectedBefore: true, machine: forgeId } as const)
      : connectedState(
          1,
          "1",
          updates || both
            ? ["agent-updates", ...(checks ? ["agent-update-checks"] : [])]
            : custom
              ? ["custom-acp"]
              : remoteFeatures,
          forgeId,
        );
    const remote = sshSummary(forgeId, long, undefined, { state });
    const machines = fakeMachines(remoteFirst ? [remote, local] : [local, remote]);
    const a = fakeServer(local.state);
    const b = fakeServer(state);
    machines.part.server = (id) => (id === "local" ? a.server : b.server);
    const desktop = { machines: machines.part, server: a.server };
    const workspace = createWorkspace(desktop);
    const { user } = renderApp({ workspace, desktop, ...size });
    const live = away ? [a] : [a, b];
    await waitFor(() => {
      for (const fake of live) expect(fake.waiting()).toContain("directory.subscribe");
    });
    await act(async () => {
      for (const fake of live)
        fake.subscribed(1, {
          epoch: "e",
          seq: 1,
          reset: true,
          entities: both
            ? [
                {
                  kind: "settings",
                  id: "machine",
                  seq: 1,
                  data: {
                    ...sampleSettings,
                    updateAgents: fake === a,
                    onlyHere: own && (away || fake === b) ? ["agentPreferences"] : [],
                    newSessionAgent:
                      different && fake === a
                        ? { agent: "future", model: null, thinkingLevel: null, fast: false }
                        : null,
                    agentPreferences: different
                      ? {
                          future: {
                            env: [{ name: "ZONE", value: fake === a ? "north" : "south" }],
                            ...(fake === b && { off: true }),
                          },
                        }
                      : {},
                    ...everySettings,
                    ...(fake === b && remoteSettings),
                  },
                },
              ]
            : [],
        });
    });
    const answer = async (fake: typeof a, agents: readonly Agent[]) => {
      await waitFor(() => expect(fake.waiting()).toContain("agents.list"));
      await act(async () => fake.replyTo("agents.list", result({ agents: [...agents] })));
    };
    async function listed(agents: Agent[], detail = false) {
      await answer(a, agents);
      act(() => (detail ? openAgentSettings(agents[0]!.id, forgeId) : openSettings("agents")));
      for (const fake of live) {
        await waitFor(() => expect(fake.waiting()).toContain("agents.setupRuns"));
        while (fake.waiting().includes("agents.list")) await answer(fake, agents);
        await act(async () => fake.replyTo("agents.setupRuns", result({ runs: [] })));
      }
    }
    return { user, a, b, listed, machines };
  }

  const capable = {
    ...target,
    state: "ready" as const,
    message: null,
    capabilities: { ...noCapabilities, models: true },
  };

  test("custom limits wait for one supported computer and leave the older one alone", async () => {
    const { user, a, b, listed } = await start({ limits: true });
    await listed([capable]);
    expect(screen.queryByRole("button", { name: "Add source" })).toBeNull();
    expect(a.waiting()).not.toContain("usage.limitSource");
    await user.click(screen.getByRole("combobox", { name: "Custom limits computer" }));
    await user.click(await screen.findByRole("option", { name: /desk/i }));
    await waitFor(() => expect(a.waiting()).toContain("usage.limitSource"));
    await act(async () =>
      a.replyTo(
        "usage.limitSource",
        result({ address: null, name: null, enabled: false, keySet: false }),
      ),
    );
    await user.click(await screen.findByRole("button", { name: "Add source" }));
    const dialog = within(screen.getByRole("dialog", { name: "Custom limits" }));
    await user.type(dialog.getByLabelText("Address"), "https://example.org{Escape}");
    expect(screen.queryByRole("dialog", { name: "Custom limits" })).toBeNull();
    expect(a.waiting()).not.toContain("usage.setLimitSource");
    expect(b.waiting()).not.toContain("usage.limitSource");
  });

  test("a name is saved on every computer that keeps it, and the older one is named", async () => {
    const { user, a, b, listed } = await start({
      both: true,
      remoteSettings: { agentDetails: undefined },
    });
    await listed([capable], true);
    expect(await screen.findByText(new RegExp(`^${long} shows the usual name until`))).toBeTruthy();
    await user.type(screen.getByRole("textbox", { name: "Name for Future" }), "Night shift{Enter}");
    expect(a.requests.findLast((r) => r.method === "settings.update")?.params).toEqual({
      agentDetails: { future: { name: "Night shift" } },
      changed: { agentDetails: ["future"] },
      scope: "everywhere",
    });
    expect(b.waiting()).not.toContain("settings.update");
    expect(button("Remove on desk")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Remove on " + long })).toBeNull();
  });

  test("a computer that went away does not decide the name and the colour shown", async () => {
    const { a, b, listed } = await start({
      both: true,
      everySettings: { agentDetails: { future: { name: "Old", colour: "#d14343" } } },
    });
    await listed([{ ...capable, capabilities: noCapabilities }], true);
    const field = () => screen.getByRole<HTMLInputElement>("textbox", { name: "Name for Future" });
    await waitFor(() => expect(field().value).toBe("Old"));
    act(() => a.setState({ ...onLocal, state: "not-running", connectedBefore: true }));
    const settings = {
      ...sampleSettings,
      agentDetails: { future: { name: "New", colour: "#3a6fe0" } },
    };
    await act(async () =>
      b.changed(1, "e", 1, 2, [{ kind: "settings", id: "machine", seq: 2, data: settings }]),
    );
    await waitFor(() => expect(field().value).toBe("New"));
    expect(screen.getByRole("radio", { checked: true })).toBe(
      screen.getByRole("radio", { name: "Blue" }),
    );
  });

  test("the row says where an agent is turned off or removed", async () => {
    const { user, a, b, listed } = await start({
      both: true,
      remoteSettings: {
        agentPreferences: { future: { off: true }, other: { off: true } },
        agentDetails: { other: { removed: true } },
      },
    });
    await listed([capable, { ...capable, id: "other", name: "Other" }]);
    expect(button(/^Future/).textContent).toBe(`Future Turned off on ${long}`);
    expect(button(/^Other/).textContent).toBe(`Other Removed on ${long}`);
    await user.click(button(/^Other/));
    await user.click(await screen.findByRole("button", { name: "Add back on " + long }));
    expect(a.waiting()).not.toContain("settings.update");
    expect(b.requests.findLast((r) => r.method === "settings.update")?.params).toMatchObject({
      agentPreferences: { future: { off: true } },
      agentDetails: {},
    });
  });

  test("Add back brings an agent that was removed everywhere back on both, and Update all leaves it", async () => {
    const { user, a, b, listed } = await start({
      both: true,
      everySettings: {
        agentPreferences: { future: { off: true } },
        agentDetails: { future: { colour: "#7757dc", removed: true } },
      },
    });
    await listed([{ ...target, state: "outdated", setup: sampleSetup }]);
    const group = () => within(screen.getByRole("region", { name: "Removed" }));
    expect(screen.queryByRole("button", { name: "Update all" })).toBeNull();
    await user.click(group().getByRole("button", { name: "Future" }));
    expect(
      await screen.findByText(new RegExp(`^You removed this agent on desk and ${long}\\.`)),
    ).toBeTruthy();
    await user.click(button("Back to agents"));
    await user.click(group().getByRole("button", { name: "Add back Future" }));
    for (const fake of [a, b])
      expect(fake.requests.findLast((r) => r.method === "settings.update")?.params).toMatchObject({
        agentPreferences: {},
        agentDetails: { future: { colour: "#7757dc" } },
      });
  });

  test("adding a shared model preserves each computer's variables and other choices", async () => {
    const { user, a, b, listed } = await start({ both: true, different: true });
    await listed([capable], true);
    while (a.waiting().includes("agents.models"))
      await act(async () => a.replyTo("agents.models", result({ models: [] })));
    const form = within(screen.getByRole("form", { name: "Add a model" }));
    await user.type(form.getByLabelText("Model id for Future"), "new-model");
    await user.click(form.getByRole("button", { name: "Add" }));
    for (const fake of [a, b]) {
      expect(fake.requests.find((r) => r.method === "settings.update")?.params).toMatchObject({
        agentPreferences: {
          future: {
            added: [{ id: "new-model" }],
            env: [{ name: "ZONE", value: fake === a ? "north" : "south" }],
            ...(fake === b && { off: true }),
          },
        },
      });
    }
    await act(async () => {
      a.replyTo("settings.update", result({}));
      b.replyTo("settings.update", { outcome: "error", code: "session_busy", message: "Busy" });
    });
    const field = form.getByLabelText<HTMLInputElement>("Model id for Future");
    expect(field.value).toBe("new-model");
    await user.click(form.getByRole("button", { name: "Add" }));
    await act(async () => {
      for (const fake of [a, b]) fake.replyTo("settings.update", result({}));
    });
    expect(field.value).toBe("");
  });

  describe("undoing a change to all models of a provider", () => {
    const named = (provider: string, names: string[]) =>
      names.map((name) => ({
        id: name.toLowerCase(),
        name,
        provider,
        description: null,
        isDefault: false,
        thinkingLevels: [],
      }));
    const models = [
      ...named("OpenAI", ["Large", "Small"]),
      ...named("OpenRouter", ["Kimi", "Glm"]),
    ];

    async function detail(hidden: string[]) {
      const { user, a, b, listed } = await start({ both: true });
      await listed([capable], true);
      while (a.waiting().includes("agents.models"))
        await act(async () => a.replyTo("agents.models", result({ models })));
      const computer = (fake: typeof a, hidden: string[]) => {
        let data: MachineSettings = {
          ...sampleSettings,
          newSessionAgent: null,
          onlyHere: [],
          agentPreferences: { future: { hidden } },
          onlyModels: {},
        };
        let seq = 1;
        async function publish(change: Partial<MachineSettings>) {
          data = { ...data, ...change };
          const entity = { kind: "settings", id: "machine", seq: seq + 1, data } as Entity;
          await act(async () => {
            fake.changed(1, "e", seq, ++seq, [entity]);
            await fakeTurn(100);
          });
        }
        return {
          publish,
          async save() {
            const request = fake.requests.find((r) => r.method === "settings.update")!;
            await publish(request.params as Partial<MachineSettings>);
            await act(async () => fake.replyTo("settings.update", result({})));
          },
          choices: () => ({
            hidden: data.agentPreferences?.future?.hidden ?? [],
            only: data.onlyModels?.future,
          }),
        };
      };
      const desk = computer(a, []);
      const forge = computer(b, hidden);
      for (const each of [desk, forge]) await each.publish({});
      async function press(...names: string[]) {
        for (const name of names) {
          await user.click(await screen.findByRole("button", { name }));
          for (const each of [desk, forge]) await each.save();
        }
      }
      return { desk, forge, press };
    }

    test("gives each computer back the models it had", async () => {
      const { desk, forge, press } = await detail(["small"]);
      await press("Hide all, OpenRouter", "Undo");
      expect(desk.choices()).toEqual({ hidden: [], only: undefined });
      expect(forge.choices()).toEqual({ hidden: ["small"], only: undefined });
    });

    test.each(["Hide", "Show"])(
      "after %s all keeps a later choice of the other computer and what new models do",
      async (action) => {
        const { desk, forge, press } = await detail([]);
        await press("Hide all, OpenAI", "Hide all, OpenRouter");
        if (action === "Show") await press("Show all, OpenAI", "Show all, OpenRouter");
        await forge.publish(
          action === "Hide"
            ? {
                agentPreferences: { future: { hidden: ["small", "kimi", "glm"] } },
                onlyModels: { future: ["large"] },
              }
            : { agentPreferences: { future: { hidden: ["large"] } } },
        );
        await press("Undo");
        if (action === "Hide") {
          expect(desk.choices()).toEqual({ hidden: ["large", "small"], only: undefined });
          expect(forge.choices()).toEqual({ hidden: ["small"], only: undefined });
        } else {
          expect(desk.choices().only).toEqual(["large", "small"]);
          expect(forge.choices().only).toEqual(["small"]);
        }
      },
    );
  });

  test.each([
    [1920, 1080],
    [2560, 1440],
    [3840, 2160],
  ])("Agents stays beside the Settings list at %i × %i", async (width, height) => {
    const measure = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(width);
    onTestFinished(() => measure.mockRestore());
    const { user, listed } = await start({ size: { width, height } });
    await listed([target]);
    const page = within(screen.getByRole("group", { name: "Agents" }));
    expect(page.getByRole("navigation", { name: "Settings pages" })).toBeTruthy();
    await user.click(page.getByRole("button", { name: /Future Signed out on 2/ }));
    for (const name of ["desk", long]) {
      expect(
        within(page.getByRole("region", { name })).getByRole("button", {
          name: "Sign in to Future on " + name,
        }),
      ).toBeTruthy();
    }
  });

  test("returning to Settings reopens the combined agents page", async () => {
    const { listed } = await start();
    await listed([target]);
    act(() => openSettings("general"));
    act(() => openSettings("agents"));
    expect(await screen.findByText("Signed out on 2")).toBeTruthy();
    act(() => closeSettings());
    await waitFor(() => expect(screen.queryByRole("group", { name: "Agents" })).toBeNull());
    act(() => openSettings());
    expect(await screen.findByText("Signed out on 2")).toBeTruthy();
  });

  test("quick replies are changed only on the named computer", async () => {
    const { user, a, b, listed } = await start({ both: true });
    await listed(
      [{ ...target, capabilities: { ...noCapabilities, steer: true, sideChat: true } }],
      true,
    );
    await user.click(screen.getByRole("switch", { name: /Quick replies while it works on desk/ }));
    expect(a.requests.find((r) => r.method === "settings.update")?.params).toMatchObject({
      quickReplies: { future: expect.any(Boolean) },
      changed: { quickReplies: ["future"] },
    });
    expect(b.waiting()).not.toContain("settings.update");
    await act(async () =>
      a.replyTo("settings.update", { outcome: "error", code: "session_busy", message: "Busy" }),
    );
    expect(
      within(screen.getByRole("region", { name: "desk" })).getByRole("alert").textContent,
    ).toContain("desk");
  });

  test("launch settings stay on the selected computer and older servers still offer variables", async () => {
    const { user, a, b, listed } = await start({ both: true, launch: true });
    await listed([{ ...target, id: "codex", name: "Codex" }], true);
    await user.click(await screen.findByText("Advanced on desk"));
    await user.click(screen.getByText("Advanced on " + long));
    await waitFor(() => expect(a.waiting()).toContain("agents.getLaunch"));
    await act(async () => a.replyTo("agents.getLaunch", result({ command: null, args: [] })));
    const desk = within(screen.getByRole("region", { name: "desk" }));
    const older = within(screen.getByRole("region", { name: long }));
    expect(older.queryByLabelText("Command")).toBeNull();
    expect(older.getByRole("button", { name: "Add variable" })).toBeTruthy();
    const field = await desk.findByLabelText("Command");
    fireEvent.change(field, { target: { value: "custom" } });
    const save = desk.getByRole<HTMLButtonElement>("button", { name: "Save" });
    await user.click(save);
    expect(save.disabled).toBe(true);
    expect(a.requests.find((r) => r.method === "agents.setLaunch")?.params).toEqual({
      agent: "codex",
      command: "custom",
      args: [],
    });
    expect(
      b.requests.some((r) => r.method === "agents.getLaunch" || r.method === "agents.setLaunch"),
    ).toBe(false);
    act(() => a.setState({ ...onLocal, state: "not-running", connectedBefore: true }));
    await waitFor(() => expect(save.disabled || !save.isConnected).toBe(true));
  });

  test("losing another connection keeps a variable being typed on desk", async () => {
    const { user, b, listed } = await start({ both: true });
    await listed([target], true);
    await user.click(screen.getByText("Advanced on desk"));
    await user.click(
      within(screen.getByRole("region", { name: "desk" })).getByRole("button", {
        name: "Add variable",
      }),
    );
    const field = () =>
      within(screen.getByRole("form", { name: "New variable" })).getByRole<HTMLInputElement>(
        "textbox",
        { name: "Name" },
      );
    await user.type(field(), "ZONE");
    act(() =>
      b.setState({ ...onLocal, state: "not-running", connectedBefore: true, machine: forgeId }),
    );
    await screen.findByText(`Connect to ${long} to see its agents.`);
    expect(field().value).toBe("ZONE");
  });

  test("a starting agent can still be turned on everywhere when only one computer has it on", async () => {
    const { user, b, listed } = await start({ both: true, different: true });
    await listed([target], true);
    const toggle = screen.getByRole("checkbox", { name: /Turned on/ });
    expect(toggle.getAttribute("aria-checked")).toBe("mixed");
    await user.click(toggle);
    expect(b.requests.find((r) => r.method === "settings.update")?.params).toMatchObject({
      agentPreferences: { future: { env: [{ name: "ZONE", value: "south" }] } },
    });
    expect(b.requests.find((r) => r.method === "settings.update")?.params).not.toHaveProperty(
      "agentPreferences.future.off",
    );
  });

  test("checking all computers inspects each custom command on its computer", async () => {
    const { user, a, b, listed } = await start({ both: true });
    await listed([
      { ...target, acp: { auth: [] } },
      { ...target, id: "other", acp: { auth: [] } },
      { ...target, id: "built-in" },
    ]);
    await user.click(button("Check again"));
    for (const fake of [a, b]) {
      expect(
        fake.requests.filter((r) => r.method === "agents.models").map((r) => r.params),
      ).toEqual([
        { agent: "future", refresh: "now" },
        { agent: "other", refresh: "now" },
      ]);
      for (let i = 0; i < 2; i++)
        await act(async () => fake.replyTo("agents.models", result({ models: [] })));
      expect(fake.waiting()).toContain("agents.list");
    }
  });

  test.each([true, false])(
    "with one computer away, Check again inspects local commands before listing (updates %s)",
    async (enabled) => {
      const { user, a, b, listed } = await start({
        both: true,
        away: true,
        checks: true,
        everySettings: { checkAgentUpdates: enabled },
      });
      await listed([
        { ...capable, acp: { auth: [] } },
        { ...target, id: "built-in" },
      ]);
      while (a.waiting().includes("agents.models"))
        await act(async () => a.replyTo("agents.models", result({ models: [] })));
      await user.click(button("Check again"));
      expect(a.requests.filter((r) => r.method === "agents.models").map((r) => r.params)).toEqual([
        { agent: "future", refresh: "now" },
      ]);
      expect(a.waiting()).not.toContain("agents.list");
      await act(async () => a.replyTo("agents.models", result({ models: [] })));
      expect(a.waiting()).toContain("agents.list");
      expect(a.requests.filter((r) => r.method === "agents.list").at(-1)?.params).toEqual(
        enabled ? { checkUpdates: true } : {},
      );
      expect(b.waiting()).not.toContain("agents.models");
    },
  );

  test("local health checks stay available with one computer away and release checks off", async () => {
    const { user, a, listed } = await start({
      both: true,
      away: true,
      checks: true,
      everySettings: { checkAgentUpdates: false },
    });
    await listed([target]);
    await user.click(button("Check again"));
    expect(a.requests.find((r) => r.method === "agents.list")?.params).toEqual({});
  });

  test("checking a custom command can discover its first models", async () => {
    const { user, a, listed } = await start({ both: true });
    await listed([{ ...target, acp: { auth: [] } }], true);
    await user.click(button("Check again on desk"));
    expect(a.requests.find((r) => r.method === "agents.models")?.params).toEqual({
      agent: "future",
      refresh: "now",
    });
    act(() =>
      a.emit({
        kind: "event",
        connection: 1,
        name: "agents.modelsChanged",
        data: { agent: "future" },
      }),
    );
    await act(async () =>
      a.replyTo("agents.models", {
        outcome: "error",
        code: "agent_unavailable",
        message: "Inspection failed.",
      }),
    );
    await act(async () =>
      a.replyTo("agents.models", { outcome: "error", code: "unsupported", message: "No models." }),
    );
    expect(
      within(screen.getByRole("region", { name: "desk" })).getByRole("alert").textContent,
    ).toContain("Inspection failed.");
  });
  test("mixed update checks apply to both computers without changing automatic updates", async () => {
    const { listed, a, b, user } = await start({
      both: true,
      checks: true,
      remoteSettings: { checkAgentUpdates: false },
    });
    await listed([target]);
    const toggle = screen.getByRole("checkbox", { name: /Check for agent updates/ });
    expect(toggle.getAttribute("aria-checked")).toBe("mixed");
    await user.click(toggle);
    for (const fake of [a, b]) {
      expect(fake.requests.find((r) => r.method === "settings.update")?.params).toEqual({
        checkAgentUpdates: true,
      });
      await act(async () => fake.replyTo("settings.update", result({})));
    }
  });

  test("an older server retains automatic updates and receives ordinary lists", async () => {
    const { listed, a, b, user } = await start({ both: true });
    await listed([target]);
    expect(screen.queryByText("Check for agent updates")).toBeNull();
    await user.click(button("Check again"));
    for (const fake of [a, b]) {
      await waitFor(() => expect(fake.waiting()).toContain("agents.list"));
      expect(fake.requests.find((r) => r.method === "agents.list")?.params).toEqual({});
    }
  });

  test("checking desk refreshes its models and agents together", async () => {
    const { user, a, b, listed } = await start({ both: true });
    await listed([capable], true);
    while (a.waiting().includes("agents.models"))
      await act(async () => a.replyTo("agents.models", result({ models: [] })));
    await user.click(button("Check again on desk"));
    expect(a.waiting()).toContain("agents.list");
    expect(a.requests.find((r) => r.method === "agents.models")?.params).toEqual({
      agent: "future",
      refresh: "now",
    });
    expect(b.waiting()).not.toContain("agents.models");
  });

  test("a refused individual setting names its computer", async () => {
    const { user, b, listed } = await start({ both: true, own: true });
    await listed([target], true);
    await user.click(screen.getByRole("switch", { name: "Turned on · " + long }));
    await act(async () =>
      b.replyTo("settings.update", { outcome: "error", code: "session_busy", message: "Busy" }),
    );
    expect(
      within(screen.getByRole("region", { name: long })).getByRole("alert").textContent,
    ).toContain(long);
  });

  test("updates each eligible agent on the supported server while keeping both lists visible", async () => {
    const { user, a, b, listed } = await start({ updates: true });
    const old = { ...target, state: "outdated" as const, setup: sampleSetup };
    const agents = [old, { ...old, id: "other", name: "Other" }];
    await listed(agents);
    expect(screen.queryByRole("tab")).toBeNull();
    expect(screen.getAllByText("Update on 2")).toHaveLength(2);
    await user.click(button("Update all"));
    for (const agent of ["future", "other"]) {
      expect(b.requests.find((r) => r.method === "agents.setupStart")?.params).toEqual({
        agent,
        action: "install",
      });
      expect(screen.getByText(/much too long.*Updating/)).toBeTruthy();
      await act(async () =>
        b.replyTo("agents.setupStart", { outcome: "error", code: "session_busy", message: "Busy" }),
      );
    }
    expect(a.waiting()).not.toContain("agents.setupStart");
    await user.click(button("Check again"));
    expect(screen.getAllByText("Update on 2")).toHaveLength(2);
  });

  test("an agent link opens the shared page and install uses only checked computers", async () => {
    const { user, a, b, listed } = await start();
    const missing = { ...target, state: "missing" as const, setup: sampleSetup };
    await listed([missing], true);
    expect(await screen.findByRole("heading", { name: "Future" })).toBeTruthy();
    expect(
      screen
        .getAllByText("What will run")
        .map((line) => line.closest("summary")!.getAttribute("aria-label")),
    ).toEqual(["desk", long].map((name) => `What will run: Install Future on ${name}`));
    await user.click(button("Install"));
    const desk = screen.getByRole<HTMLInputElement>("checkbox", { name: "desk" });
    expect(desk.checked).toBe(true);
    await user.click(desk);
    await user.click(button("Install selected"));
    expect(a.waiting()).not.toContain("agents.setupStart");
    expect(b.waiting()).toContain("agents.setupStart");
    await user.click(button("Back to agents"));
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: /Future.*Not installed/ }),
      ),
    );
    await user.keyboard("{Enter}");
    await waitFor(() => expect(document.activeElement).toBe(button("Back to agents")));
  });

  test("one mixed switch and one shared choice write to both computers, sign-in stays on one", async () => {
    const { user, a, b, listed } = await start({ both: true });
    await listed([target]);
    const toggle = screen.getByRole("checkbox", { name: /Update agents/ });
    expect(screen.getByText("On for 1 of 2")).toBeTruthy();
    await user.click(toggle);
    for (const fake of [a, b]) {
      expect(fake.requests.find((r) => r.method === "settings.update")?.params).toEqual({
        updateAgents: true,
      });
      await act(async () => fake.replyTo("settings.update", result({})));
    }
    await user.click(button(/Future.*Signed out on 2/));
    await user.click(screen.getByRole("switch", { name: "Turned on" }));
    for (const fake of [a, b]) {
      expect(fake.requests.find((r) => r.method === "settings.update")?.params).toMatchObject({
        agentPreferences: { future: { off: true } },
        scope: "everywhere",
      });
    }
    await user.click(button("Sign in to Future on desk"));
    expect(await screen.findByRole("dialog", { name: "Sign in to Future on desk" })).toBeTruthy();
    await user.click(button("Start on desk"));
    expect(a.waiting()).toContain("agents.setupStart");
    expect(b.waiting()).not.toContain("agents.setupStart");
    await act(async () =>
      a.replyTo("agents.setupStart", { outcome: "error", code: "session_busy", message: "Busy" }),
    );
    expect(screen.getByText("desk · Busy")).toBeTruthy();
  });

  test("one update per computer runs on both and shared changes leave an own choice alone", async () => {
    const { user, a, b, listed } = await start({ both: true, own: true });
    await listed([
      { ...target, state: "outdated", setup: sampleSetup },
      { ...target, id: "ready", name: "Ready agent", state: "ready", message: null },
    ]);
    expect(screen.getByText("Ready on 2 computers")).toBeTruthy();
    await user.click(button("Update all"));
    for (const fake of [a, b])
      expect(fake.requests.find((r) => r.method === "agents.setupStart")?.params).toEqual({
        agent: "future",
        action: "install",
      });
    await user.click(button(/Ready agent.*Ready on 2/));
    await user.click(screen.getByRole("switch", { name: "Turned on" }));
    expect(a.waiting()).toContain("settings.update");
    expect(b.waiting()).not.toContain("settings.update");
    expect(button("Use the shared value on " + long)).toBeTruthy();
  });

  test.each([false, true])(
    "a draft model reaches both computers after reconnect (remote first: %s)",
    async (remoteFirst) => {
      const { user, a, b, listed } = await start({ both: true, away: true, remoteFirst });
      await listed([capable], remoteFirst);
      if (!remoteFirst) await user.click(button("Future"));
      const field = () => screen.getByLabelText<HTMLInputElement>("Model id for Future");
      await user.type(await screen.findByLabelText("Model id for Future"), "new-model");
      await reconnect(b);
      await waitFor(() => expect(b.waiting()).toContain("agents.list"));
      await act(async () => b.replyTo("agents.list", result({ agents: [capable] }, 2)));
      expect(field().value).toBe("new-model");
      await user.click(
        within(screen.getByRole("form", { name: "Add a model" })).getByRole("button", {
          name: "Add",
        }),
      );
      for (const fake of [a, b]) {
        expect(fake.requests.find((r) => r.method === "settings.update")?.params).toMatchObject({
          agentPreferences: { future: { added: [{ id: "new-model" }] } },
        });
      }
    },
  );

  test("a shared model draft follows the new source while favorites stay on each computer", async () => {
    const key = "whaleshark.favoriteModels.local";
    const favorite = { agent: "future", model: "first", name: "First" };
    localStorage.setItem(key, JSON.stringify([favorite]));
    onTestFinished(() => localStorage.removeItem(key));
    const { user, a, b, listed } = await start({ both: true, remoteFirst: true });
    await listed([capable]);
    await user.click(button(/Future/));
    await user.type(await screen.findByLabelText("Model id for Future"), "part");
    await user.type(screen.getByLabelText("Display name, optional"), "Partial");
    expect(b.waiting()).toContain("agents.models");
    act(() =>
      b.setState({ ...onLocal, machine: forgeId, state: "not-running", connectedBefore: true }),
    );
    await screen.findByText(`Connect to ${long} to see its agents.`);
    const models = [
      { id: "second", name: "Second", description: null, isDefault: false, thinkingLevels: [] },
    ];
    await act(async () => a.replyTo("agents.models", result({ models })));
    await user.click(await screen.findByRole("button", { name: "Favorite Second" }));
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual([
      favorite,
      { agent: "future", model: "second", name: "Second" },
    ]);
    expect(screen.getByDisplayValue("Partial")).toBeTruthy();
    await user.click(
      within(screen.getByRole("form", { name: "Add a model" })).getByRole("button", {
        name: "Add",
      }),
    );
    expect(a.waiting()).toContain("settings.update");
    expect(screen.queryByDisplayValue("part")).toBeTruthy();
  });

  test("a changed model name survives reconnect until cancelled", async () => {
    const { user, a, b, listed } = await start({ both: true, away: true, own: true });
    await listed([capable]);
    await user.click(button("Future"));
    await waitFor(() => expect(a.waiting()).toContain("agents.models"));
    await act(async () =>
      a.replyTo(
        "agents.models",
        result({
          models: [
            {
              id: "mine",
              name: "mine",
              added: true,
              description: null,
              isDefault: false,
              thinkingLevels: [],
            },
          ],
        }),
      ),
    );
    await user.click(await screen.findByRole("button", { name: "Actions for mine" }));
    await user.click(await screen.findByRole("menuitem", { name: "Rename" }));
    await user.type(screen.getByLabelText("Name of mine"), "Fresh");
    await reconnect(b);
    expect(screen.queryByDisplayValue("Fresh")).toBeTruthy();
    await user.keyboard("{Escape}");
    expect(screen.queryByLabelText("Name of mine")).toBeNull();
    await waitFor(() => expect(b.waiting()).toContain("agents.setupRuns"));
  });

  test("clearing a model draft lets the returning computer join the page", async () => {
    const { user, b, listed } = await start({ both: true, away: true, own: true });
    await listed([capable]);
    await user.click(button("Future"));
    const field = screen.getByLabelText<HTMLInputElement>("Model id for Future");
    await user.type(field, "part");
    await reconnect(b);
    expect(screen.getByDisplayValue("part")).toBe(field);
    await user.clear(field);
    await waitFor(() => expect(b.waiting()).toContain("agents.setupRuns"));
  });

  test("an added agent starts sign-in and opens the terminal on the selected computer", async () => {
    const { user, a, b, listed } = await start({ remoteFeatures: ["custom-acp", "acp-offers"] });
    await listed([{ ...target, setup: undefined, acp: { auth: [] } }], true);
    await act(async () =>
      b.replyTo(
        "agents.acpOffers",
        result({
          options: [],
          commands: [],
          known: false,
          auth: [{ id: "login", kind: "terminal", name: "Account terminal" }],
        }),
      ),
    );
    const remote = within(screen.getByRole("region", { name: long }));
    await user.click(remote.getByRole("button", { name: "Account terminal" }));
    await user.click(remote.getByRole("button", { name: "Sign in" }));
    expect(b.requests.find((r) => r.method === "agents.setupStart")?.params).toEqual({
      agent: target.id,
      action: "signIn",
      acpMethod: "login",
    });
    expect(a.waiting()).not.toContain("agents.setupStart");
    const run: SetupRun = {
      id: crypto.randomUUID(),
      agent: target.id,
      action: "signIn",
      started: 5,
      state: "running",
      ended: null,
      check: null,
      exitCode: null,
    };
    await act(async () => b.replyTo("agents.setupStart", result({ run })));
    expect(button(`Stop on ${long}`)).toBeTruthy();
  });

  test("sign-in keeps its link when another computer disconnects", async () => {
    const { user, a, b, listed } = await start({ both: true, own: true });
    await listed([{ ...target, capabilities: capable.capabilities }]);
    await user.click(button(/Future/));
    await user.click(button(`Sign in to Future on ${long}`));
    await user.click(button(`Start on ${long}`));
    const run: SetupRun = {
      id: crypto.randomUUID(),
      agent: target.id,
      action: "signIn",
      started: 5,
      state: "running",
      ended: null,
      check: null,
      exitCode: null,
    };
    await act(async () => b.replyTo("agents.setupStart", result({ run })));
    act(() =>
      b.emit({
        kind: "event",
        connection: 1,
        name: "agents.setupOutput",
        data: { run: run.id, text: "Sign in", link: "https://example.org/login" },
      }),
    );
    const link = screen.getByRole("link", { name: "Open the sign-in page" });
    act(() => a.setState({ ...onLocal, state: "not-running", connectedBefore: true }));
    await screen.findByText("Connect to desk to see its agents.");
    expect(screen.queryByRole("link", { name: "Open the sign-in page" })).toBe(link);
    expect(button(`Stop on ${long}`).disabled).toBe(false);
    changed(b, { ...run, state: "stopped", ended: 8 });
    await user.keyboard("{Escape}");
    expect(await screen.findByText("Advanced")).toBeTruthy();
  });

  test("an idle detail page follows the remaining computer", async () => {
    const { user, b, listed } = await start({ both: true });
    await listed([target]);
    await user.click(button(/Future/));
    await screen.findByText("Advanced on desk");
    act(() =>
      b.setState({ ...onLocal, state: "not-running", connectedBefore: true, machine: forgeId }),
    );
    expect(await screen.findByText("Advanced")).toBeTruthy();
  });

  test("a variable being entered on desk survives another computer reconnecting", async () => {
    const { user, b, listed } = await start({ away: true, both: true });
    await listed([target]);
    await user.click(button("Future"));
    await user.click(screen.getByText("Advanced"));
    await user.click(button("Add variable"));
    await user.type(screen.getByLabelText("Name"), "ZONE");
    await reconnect(b);
    expect(screen.queryByDisplayValue("ZONE")).toBeTruthy();
    await user.click(button("Cancel"));
    await waitFor(() => expect(b.waiting()).toContain("agents.setupRuns"));
  });

  async function reconnect(b: ReturnType<typeof fakeServer>) {
    act(() => b.setState(connectedState(2, "1", ["custom-acp"], forgeId)));
    await waitFor(() => expect(b.waiting()).toContain("directory.subscribe"));
    await act(async () =>
      b.subscribed(2, {
        epoch: "e",
        seq: 1,
        reset: true,
        entities: [{ kind: "settings", id: "machine", seq: 1, data: sampleSettings }],
      }),
    );
    await waitFor(() =>
      expect(screen.queryByText(`Connect to ${long} to see its agents.`)).toBeNull(),
    );
  }

  test.each([false, true])(
    "a command survives its own computer disconnecting (another online: %s)",
    async (another) => {
      const { user, a, listed } = await start({ away: !another, custom: true });
      await listed([target]);
      await user.click(button("Add agent"));
      await user.click(screen.getByText("Use your own command"));
      await user.type(screen.getByLabelText("Name"), "Pebble");
      await user.type(screen.getByLabelText("Command"), "pebble");
      await user.type(screen.getByLabelText("Arguments"), "--file{Enter}two words");
      await user.type(screen.getByLabelText("Environment variables"), "MODE=quiet");

      act(() => a.setState({ ...onLocal, state: "not-running", connectedBefore: true }));
      await waitFor(() => expect(button("Continue").disabled).toBe(true));
      act(() => a.setState(connectedState(2, "1", ["custom-acp"])));
      await waitFor(() => expect(a.waiting()).toContain("directory.subscribe"));
      await act(async () => a.subscribed(2, { epoch: "e", seq: 1, reset: true, entities: [] }));
      expect(screen.getByLabelText<HTMLInputElement>("Name").value).toBe("Pebble");
      expect(screen.getByLabelText<HTMLInputElement>("Command").value).toBe("pebble");
      expect(screen.getByLabelText<HTMLTextAreaElement>("Arguments").value).toBe(
        "--file\ntwo words",
      );
      expect(screen.getByLabelText<HTMLTextAreaElement>("Environment variables").value).toBe(
        "MODE=quiet",
      );
      await waitFor(() => expect(button("Continue").disabled).toBe(false));
      await user.click(button("Continue"));
      expect(screen.getByText(/It runs as you on desk/)).toBeTruthy();
      act(() => a.setState({ ...onLocal, state: "not-running", connectedBefore: true }));
      await waitFor(() => expect(button("Add").disabled).toBe(true));
      await user.keyboard("{Escape}");
      expect(screen.queryByRole("dialog", { name: "Add agent" })).toBeNull();
      if (another) {
        await user.click(button("Add agent"));
        await user.click(screen.getByText("Use your own command"));
        expect(screen.getByLabelText<HTMLTextAreaElement>("Environment variables").value).toBe("");
      }
    },
  );

  test.each(["reconnecting", "disconnecting"])(
    "a command being entered on desk survives another computer %s",
    async (change) => {
      const { user, b, listed } = await start({ away: change === "reconnecting" });
      await listed([target]);
      await user.click(button("Add agent"));
      await user.click(screen.getByText("Use your own command"));
      await user.type(screen.getByLabelText("Name"), "Pebble");
      await user.type(screen.getByLabelText("Command"), "pebble");
      await user.type(screen.getByLabelText("Arguments"), "--ac");

      if (change === "reconnecting") await reconnect(b);
      else {
        act(() =>
          b.setState({ ...onLocal, state: "not-running", connectedBefore: true, machine: forgeId }),
        );
        await screen.findByText(`Connect to ${long} to see its agents.`);
      }
      expect(screen.queryByRole("dialog", { name: "Add agent" })).toBeTruthy();
      expect(screen.getByLabelText<HTMLInputElement>("Command").value).toBe("pebble");
      expect(screen.getByLabelText<HTMLTextAreaElement>("Arguments").value).toBe("--ac");
      await user.type(screen.getByLabelText("Arguments"), "p");

      await user.click(button("Continue"));
      expect(screen.getByText("pebble --acp")).toBeTruthy();
      expect(screen.getByText(/It runs as you on desk/)).toBeTruthy();
    },
  );

  test("one connected computer stays simple and the other gets the last choice after reconnect", async () => {
    const { user, b, listed } = await start({ both: true, away: true });
    await listed([target]);
    expect(button("Future")).toBeTruthy();
    expect(screen.queryByText(/Signed out on/)).toBeNull();
    await user.click(screen.getByRole("switch", { name: /Update agents/ }));
    expect(screen.getByText(/much too long.*will get the change/)).toBeTruthy();
    expect(b.waiting()).not.toContain("settings.update");
    act(() => closeSettings());
    act(() => b.setState(connectedState(2, "1", ["agent-updates"], forgeId)));
    await waitFor(() => expect(b.waiting()).toContain("directory.subscribe"));
    await act(async () => b.subscribed(2, { epoch: "e", seq: 1, reset: true, entities: [] }));
    await waitFor(() =>
      expect(b.requests.find((r) => r.method === "settings.update")?.params).toEqual({
        updateAgents: false,
      }),
    );
  });

  test("a draft on desk survives reconnecting the requested computer", async () => {
    const { user, listed, b } = await start({ away: true, both: true });
    await listed([target]);
    act(() => closeSettings());
    act(() => openAgentSettings("future", forgeId));
    await user.click(await screen.findByText("Advanced on desk"));
    await user.click(button("Add variable"));
    await user.type(screen.getByLabelText("Name"), "ZONE");
    await reconnect(b);
    await waitFor(() => expect(b.waiting()).toContain("agents.list"));
    await act(async () => b.replyTo("agents.list", result({ agents: [target] }, 2)));
    expect(await screen.findByText(`Advanced on ${long}`)).toBeTruthy();
    const desk = within(screen.getByRole("region", { name: "desk" }));
    expect(desk.queryByDisplayValue("ZONE")).toBeTruthy();
  });

  test("one that is away says so and can be connected again", async () => {
    const { user, machines } = await start({ away: true });
    act(() => openAgentSettings("future", forgeId));
    expect(await screen.findByText(`Connect to ${long} to see its agents.`)).toBeTruthy();
    const notice = within(
      within(screen.getByRole("group", { name: "Agents" })).getByRole("region", {
        name: "Connection",
      }),
    );
    await user.click(notice.getByRole("button", { name: "Try again" }));
    expect(machines.mocks.retry).toHaveBeenCalledWith(forgeId);
  });
});

describe("the name and the colour of an agent", () => {
  const ready = (id: string, name: string): Agent => ({
    ...target,
    id,
    name,
    state: "ready",
    message: null,
  });

  async function pageOf(
    settings: Partial<MachineSettings> = {},
    agents = [ready("future", "Future"), ready("other", "Other")],
  ) {
    const source = createMockSource(
      { projects: [], sessions: [], settings: { ...sampleSettings, ...settings } },
      { agents },
    );
    const update = vi.spyOn(source, "updateSettings");
    const { user } = renderApp({ source });
    act(() => openAgentSettings("future", undefined));
    await screen.findByRole("heading", {
      name: settings.agentDetails?.["future"]?.name ?? agents[0]!.name,
    });
    return { user, source, update };
  }
  const field = () => screen.getByRole<HTMLInputElement>("textbox", { name: "Name for Future" });
  const colour = (name: string) => screen.getByRole("radio", { name });

  test("Enter saves a trimmed name, which the title takes, and an empty field takes it back", async () => {
    const { user, update } = await pageOf();
    expect(field().value).toBe("");
    expect(field().placeholder).toBe("Future");
    await user.type(field(), "  Night shift {Enter}");
    expect(update).toHaveBeenLastCalledWith({
      agentDetails: { future: { name: "Night shift" } },
      changed: { agentDetails: ["future"] },
      scope: "everywhere",
    });
    await screen.findByRole("heading", { name: "Night shift" });
    expect(screen.getByText("Future")).toBeTruthy();
    expect(field().value).toBe("Night shift");
    await user.clear(field());
    await user.tab();
    expect(update).toHaveBeenLastCalledWith(expect.objectContaining({ agentDetails: {} }));
    await screen.findByRole("heading", { name: "Future" });
  });

  test("Escape puts back what was saved and leaves Settings open", async () => {
    const { user, update } = await pageOf({ agentDetails: { future: { name: "Night shift" } } });
    await user.type(field(), " two");
    await user.keyboard("{Escape}");
    expect(field().value).toBe("Night shift");
    await user.tab();
    expect(update).not.toHaveBeenCalled();
  });

  test("the usual name typed in is no name of one's own", async () => {
    const { user, update } = await pageOf();
    await user.type(field(), "Future{Enter}");
    expect(update).not.toHaveBeenCalled();
    expect(field().value).toBe("");
  });

  test.each([
    ["x".repeat(41), "Use a name of 40 characters at most."],
    ["oTHER", "Another agent already has this name."],
    ["Night\tshift", "Use a name without line breaks, tabs and other control characters."],
  ])("%j stays as typed with the reason, and is not saved", async (name, reason) => {
    const { user, update } = await pageOf();
    await user.click(field());
    await user.paste(name);
    await user.keyboard("{Enter}");
    expect(screen.getByRole("alert").textContent).toBe(reason);
    expect(field().value).toBe(name);
    expect(field().getAttribute("aria-invalid")).toBe("true");
    await user.tab();
    expect(field().value).toBe(name);
    expect(update).not.toHaveBeenCalled();
  });

  test("a refused name is said, and the field shows what is saved", async () => {
    const { user, update } = await pageOf();
    update.mockResolvedValueOnce(failed("The disk is full."));
    await user.type(field(), "Night shift{Enter}");
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("disk is full"));
    expect(field().value).toBe("");
  });

  test("the arrow keys move between the colours, and a choice is saved and taken back", async () => {
    const { user, update } = await pageOf();
    act(() => colour("Red").focus());
    await user.keyboard("{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}");
    expect(document.activeElement).toBe(colour("Violet"));
    expect(update).not.toHaveBeenCalled();
    await user.keyboard("{Enter}");
    expect(update).toHaveBeenLastCalledWith(
      expect.objectContaining({ agentDetails: { future: { colour: "#7757dc" } } }),
    );
    await waitFor(() => expect(colour("Violet").getAttribute("aria-checked")).toBe("true"));
    expect(colour("Violet").querySelector("svg")).toBeTruthy();
    await user.click(button("Usual colour"));
    expect(update).toHaveBeenLastCalledWith(expect.objectContaining({ agentDetails: {} }));
    await waitFor(() => expect(colour("Violet").getAttribute("aria-checked")).toBe("false"));
  });

  const reef = { name: "Reef" };
  test.each<{ first: Outcome<void>; said: string }>([
    { first: ok(undefined), said: "is saved" },
    { first: failed("The disk is full."), said: "is refused" },
  ])(
    "colours pressed before the name $said follow it, and none is lost with it",
    async ({ first }) => {
      const { user, update } = await pageOf();
      let answer = () => {};
      update.mockReturnValueOnce(
        new Promise((resolve) => {
          answer = () => resolve(first);
        }),
      );
      await user.type(field(), "Reef");
      await user.click(colour("Red"));
      await user.click(colour("Blue"));
      await user.click(colour("Red"));
      expect(update).toHaveBeenCalledOnce();
      expect(update).toHaveBeenLastCalledWith(
        expect.objectContaining({ agentDetails: { future: reef } }),
      );
      await act(async () => answer());
      await waitFor(() => expect(colour("Red").getAttribute("aria-checked")).toBe("true"));
      expect(update).toHaveBeenLastCalledWith(
        expect.objectContaining({ agentDetails: { future: { ...reef, colour: "#d14343" } } }),
      );
      expect(field().value).toBe("Reef");
      expect(screen.queryByRole("alert")).toBeNull();
    },
  );

  test("another colour is saved once, when the person is done", async () => {
    const { update } = await pageOf();
    const other = screen.getByLabelText("Other colour");
    for (const value of ["#112233", "#123456"]) fireEvent.input(other, { target: { value } });
    expect(update).not.toHaveBeenCalled();
    await act(async () => other.dispatchEvent(new Event("change", { bubbles: true })));
    expect(update).toHaveBeenCalledOnce();
    expect(update).toHaveBeenLastCalledWith(
      expect.objectContaining({ agentDetails: { future: { colour: "#123456" } } }),
    );
    expect(other.getAttribute("aria-description")).toBe("Chosen");
  });

  test("an older server has neither rows nor Remove", async () => {
    await pageOf({ agentDetails: undefined });
    expect(screen.queryByRole("textbox", { name: "Name for Future" })).toBeNull();
    expect(screen.queryByRole("radiogroup", { name: "Colour" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();
  });

  test("Remove asks, takes the agent out of the list, and Add back brings all of it back", async () => {
    const look = { name: "Night shift", colour: "#7757dc" };
    const { user, update } = await pageOf({
      agentDetails: { future: look },
      agentPreferences: { future: { hidden: ["small"] } },
    });
    await user.click(button("Remove"));
    const question = within(await screen.findByRole("dialog", { name: "Remove Night shift?" }));
    expect(question.getByText(/its sign-in, your settings for it and your conversations stay/));
    await user.click(question.getByRole("button", { name: "Remove agent" }));
    expect(update).toHaveBeenLastCalledWith({
      agentPreferences: { future: { hidden: ["small"], off: true } },
      agentDetails: { future: { ...look, removed: true } },
      changed: { agentPreferences: ["future/off"], agentDetails: ["future"] },
    });
    const group = within(await screen.findByRole("region", { name: "Removed" }));
    const row = within(group.getByRole("group", { name: "Night shift" }));
    expect(row.queryByText("1.2")).toBeNull();
    await waitFor(() =>
      expect(document.activeElement).toBe(row.getByRole("button", { name: "Night shift" })),
    );
    await user.keyboard("{Enter}");
    expect(await screen.findByText(/^You removed this agent from this computer/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Turn on" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();
    await user.click(button("Back to agents"));
    await user.click(button("Add back Night shift"));
    expect(update).toHaveBeenLastCalledWith({
      agentPreferences: { future: { hidden: ["small"] } },
      agentDetails: { future: look },
      changed: { agentPreferences: ["future/off"], agentDetails: ["future"] },
    });
    await waitFor(() => expect(screen.queryByRole("region", { name: "Removed" })).toBeNull());
    expect(document.activeElement).toBe(button("Night shift"));
  });

  test("the agent that new sessions start with cannot be removed, and says why", async () => {
    await pageOf({
      newSessionAgent: { agent: "future", model: null, thinkingLevel: null, fast: false },
    });
    expect(button("Remove").disabled).toBe(true);
    expect(screen.getByText(/^New sessions start with it/)).toBeTruthy();
  });

  test("one that an older app turned on is not removed, and stays so when it is turned off", async () => {
    const { user, update } = await pageOf({ agentDetails: { future: { removed: true } } });
    await user.click(button("Actions for Future"));
    await user.click(await screen.findByRole("menuitem", { name: "Turn off" }));
    expect(update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        agentPreferences: { future: { off: true } },
        agentDetails: {},
      }),
    );
  });
});

test("Update all leaves a busy agent's reason on its row and continues with the other updates", async () => {
  const old = { ...target, state: "outdated" as const, setup: sampleSetup };
  const source = sample([
    old,
    {
      ...old,
      id: "second",
      name: "Second",
      state: "ready",
      release: { latestVersion: "2.0.0", checkedAt: 10, newer: true },
    },
    { ...old, id: "manual", setup: undefined },
    { ...target, id: "third" },
  ]);
  const start = vi
    .spyOn(source, "setupStart")
    .mockResolvedValueOnce(
      failed("A session of Future is working. Wait for it to finish.", "session_busy"),
    );
  const save = vi.spyOn(source, "updateSettings");
  const { user } = renderApp({ source });
  act(() => openSettings("agents"));
  const toggle = await screen.findByRole("switch", {
    name: "Update agents by itself while nothing is running",
  });
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  await user.click(toggle);
  expect(save.mock.calls[0]?.[0]).toMatchObject({ updateAgents: true });
  await user.click(button("Update all"));
  expect(start.mock.calls.map(([params]) => params.agent)).toEqual(["future", "second"]);
  expect(screen.getByText(/A session of Future is working/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Update all" })).toBeNull();
});

test("automatic updates can be changed before any agent is installed", async () => {
  const source = sample([{ ...target, state: "missing", setup: sampleSetup }]);
  const save = vi.spyOn(source, "updateSettings");
  const { user } = renderApp({ source });
  act(() => openSettings("agents"));
  await screen.findByRole("heading", { name: "No agents installed yet" });
  await user.click(screen.getByRole("switch", { name: /Update agents/ }));
  expect(save.mock.calls[0]?.[0]).toMatchObject({ updateAgents: true });
});

test("Add agent is a visible button that opens its dialog from the keyboard", async () => {
  const source = sample([target]);
  const user = setupUser();
  render(
    <SourceProvider source={source}>
      <AgentsPage />
    </SourceProvider>,
  );
  const add = await screen.findByRole("button", { name: "Add agent" });
  expect(add.classList.contains("bg-control")).toBe(true);
  expect(add.classList.contains("self-start")).toBe(true);
  expect(add.classList.contains("w-full")).toBe(false);
  await user.tab();
  expect(document.activeElement).toBe(add);
  await user.keyboard("{Enter}");
  const dialog = await screen.findByRole("dialog", { name: "Add agent" });
  expect(within(dialog).getByRole("textbox", { name: "Search agents" })).toBeTruthy();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(document.activeElement).toBe(add));
});

test("adding a command asks once before sending any secret", async () => {
  const source = sample([target]);
  const change = vi
    .spyOn(source, "changeAcp")
    .mockResolvedValue({ ok: true, value: { entries: [] } });
  const user = setupUser();
  render(
    <SourceProvider source={source}>
      <AgentsPage />
    </SourceProvider>,
  );
  await user.click(await screen.findByRole("button", { name: "Add agent" }));
  await user.click(screen.getByText("Use your own command"));
  await user.type(screen.getByLabelText("Name"), "Pebble");
  await user.type(screen.getByLabelText("Command"), "pebble");
  await user.type(screen.getByLabelText("Arguments"), "--acp");
  await user.type(screen.getByLabelText("Environment variables"), "KEY=made-up-value");
  await user.click(button("Continue"));
  expect(screen.getByText(/Add Pebble/)).toBeTruthy();
  expect(screen.getByText("KEY")).toBeTruthy();
  expect(screen.getByText("pebble --acp")).toBeTruthy();
  expect(screen.queryByText(/made-up-value/)).toBeNull();
  expect(change).toHaveBeenCalledTimes(1);
  await user.click(button("Add"));
  expect(change).toHaveBeenLastCalledWith({
    action: "add",
    name: "Pebble",
    command: "pebble",
    args: ["--acp"],
    env: { KEY: "made-up-value" },
  });
});

test("the registry opens on demand, filters entries and updates only on request", async () => {
  const source = sample([target]);
  const release = {
    key: "pebble",
    name: "Pebble",
    command: "npx",
    version: "2.0.0",
    args: ["-y", "pebble@2.0.0"],
    description: "Writes tests",
    missing: false,
    update: "acpone",
    defaults: { FAST_AGENT_MODE: "chat" },
  };
  const change = vi.spyOn(source, "changeAcp").mockResolvedValue({
    ok: true,
    value: {
      cached: true,
      entries: [
        release,
        {
          ...release,
          key: "leaf",
          name: "Leaf",
          description: "Reads files",
          missing: true,
          update: undefined,
        },
      ],
    },
  });
  const user = setupUser();
  render(
    <SourceProvider source={source}>
      <AgentsPage />
    </SourceProvider>,
  );
  const add = await screen.findByRole("button", { name: "Add agent" });
  expect(change).not.toHaveBeenCalled();
  await user.click(add);
  expect(screen.getByText("Showing the saved list.")).toBeTruthy();
  expect(button(/Leaf.*npx is missing/).disabled).toBe(true);
  await user.type(screen.getByLabelText("Search agents"), "tests");
  expect(screen.queryByText("Leaf")).toBeNull();
  expect(change).toHaveBeenCalledTimes(1);
  await user.click(button(/Update to 2.0.0/));
  expect(change).toHaveBeenCalledTimes(1);
  expect(screen.getByText("npx -y pebble@2.0.0")).toBeTruthy();
  expect(screen.getByText(/Update Pebble/)).toBeTruthy();
  expect(screen.getByText("FAST_AGENT_MODE=chat")).toBeTruthy();
  expect(screen.getByText(/runs as you on/)).toBeTruthy();
  await user.click(button("Update"));
  expect(change).toHaveBeenLastCalledWith({
    action: "install",
    key: "pebble",
    version: "2.0.0",
    command: "npx",
    update: release.update,
    args: release.args,
    defaults: release.defaults,
  });
});

test("a failed custom inspection is visible before any models are known", async () => {
  const source = sample([{ ...target, state: "ready", message: null, acp: { auth: [] } }]);
  vi.spyOn(source, "listModels").mockResolvedValue(failed("Inspection failed."));
  const { user } = renderApp({ source });
  act(() => openAgentSettings("future", undefined));
  await user.click(await screen.findByRole("button", { name: "Actions for Future" }));
  await user.click(await screen.findByRole("menuitem", { name: "Check again" }));
  expect(screen.getByRole("alert").textContent).toContain("Inspection failed.");
});

test("cached models keep a failed custom inspection visible", async () => {
  const source = sample([
    {
      ...target,
      state: "ready",
      message: null,
      capabilities: { ...noCapabilities, models: true },
      acp: { auth: [] },
    },
  ]);
  vi.spyOn(source, "listModels").mockImplementation(async (_, refresh) =>
    refresh === "now" ? failed("Inspection failed.") : { ok: true, value: [] },
  );
  const { user } = renderApp({ source });
  act(() => openAgentSettings("future", undefined));
  await user.click(await screen.findByRole("button", { name: "Actions for Future" }));
  await user.click(await screen.findByRole("menuitem", { name: "Check again" }));
  await act(async () => listModels(source, "future", "recent"));
  expect(screen.getByText("Inspection failed.")).toBeTruthy();
});

test.each(["ready", "signed-out"] as const)("custom command and removal when %s", async (state) => {
  const acp = {
    auth: [{ id: "login", name: "Login with Future" }],
    program: { command: "future", args: ["two words"], variables: ["TOKEN"] },
  };
  const source = sample([{ ...target, state, message: null, acp }]);
  const change = vi.spyOn(source, "changeAcp").mockResolvedValue({ ok: true, value: {} });
  const { user } = renderApp({ source });
  act(() => openAgentSettings("future", undefined));
  await user.click(await screen.findByRole("button", { name: "Remove" }));
  expect(change).not.toHaveBeenCalled();
  await user.click(button("Cancel"));
  expect(screen.getByText('future "two words"')).toBeTruthy();
  expect(screen.getByText("TOKEN")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Login with Future/ })?.textContent).toBe(
    state === "ready" ? undefined : "Login with Future",
  );
  await user.click(button("Remove"));
  await user.click(button("Remove agent"));
  expect(change).toHaveBeenCalledWith({ action: "remove", id: "future" });
});

test("custom limits check before saving, keep a failed form and never fill the saved key", async () => {
  const source = manyAgents();
  const pending = deferred<Outcome<void>>();
  const save = vi.spyOn(source, "setLimitSource").mockReturnValueOnce(pending.promise);
  const { user } = renderApp({ source });
  act(() => openSettings("agents"));
  const section = within(await screen.findByRole("region", { name: "Custom limits" }));
  await user.click(await section.findByRole("button", { name: "Add source" }));
  const dialog = () => within(screen.getByRole("dialog", { name: "Custom limits" }));
  const address = dialog().getByLabelText("Address");
  await waitFor(() => expect(document.activeElement).toBe(address));
  await user.type(address, "http://localhost:8000/count");
  const key = dialog().getByLabelText(/Bearer key/);
  expect(key).toHaveProperty("type", "password");
  await user.type(key, "sample-token{Enter}");
  const checking = dialog().getByRole("button", { name: "Checking…" });
  expect(checking).toHaveProperty("disabled", true);
  fireEvent.submit(checking.closest("form")!);
  expect(save).toHaveBeenCalledTimes(1);
  await act(async () => pending.resolve(failed("Expected a JSON object containing accounts.")));
  expect((await dialog().findByRole("alert")).textContent).toContain("object containing accounts");
  expect(key).toHaveProperty("value", "sample-token");
  expect(address).toHaveProperty("value", "http://localhost:8000/count");
  await user.click(dialog().getByRole("button", { name: "Check and save" }));
  expect(await section.findByText("localhost:8000")).toBeTruthy();
  await user.click(section.getByRole("button", { name: "Edit" }));
  expect(dialog().getByLabelText(/Bearer key/)).toHaveProperty("value", "");
  await user.type(dialog().getByLabelText(/Display name/), "Team{Enter}");
  expect(save).toHaveBeenLastCalledWith({ address: "http://localhost:8000/count", name: "Team" });
  const toggle = await section.findByRole("switch", { name: "Team" });
  await user.click(toggle);
  await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("false"));
  await user.click(section.getByRole("button", { name: "Disconnect" }));
  expect(await source.limitSource()).toEqual(
    ok({
      name: "Team",
      address: "http://localhost:8000/count",
      keySet: false,
      enabled: false,
    }),
  );
});

test("review a download, go back to the search, cancel and retry with a new request", async () => {
  const source = sample([target]);
  const entry = {
    key: "small-stone",
    name: "Pebble",
    version: "1.2.3",
    description: "Writes tests",
    command: "./pebble",
    args: ["two words"],
    missing: false,
    download: { bytes: 321 },
    docs: "https://example.org/docs",
    source: "https://example.org",
    defaults: { API_TOKEN: "hidden-value", MODE: "chat" },
  };
  let finish: (value: Outcome<{ id?: string }>) => void = () => {};
  const change = vi.spyOn(source, "changeAcp").mockImplementation(async (request) => {
    if (request.action === "registry") return ok({ entries: [entry] });
    if (request.action === "cancelDownload") {
      finish(failed("Download cancelled."));
      return ok({});
    }
    return new Promise<Outcome<{ id?: string }>>((resolve) => {
      finish = resolve;
    });
  });
  const events = vi.spyOn(source, "subscribeSetup");
  const user = setupUser();
  render(
    <SourceProvider source={source}>
      <AgentsPage />
    </SourceProvider>,
  );
  await user.click(await screen.findByRole("button", { name: "Add agent" }));
  const search = screen.getByLabelText("Search agents");
  fireEvent.change(search, { target: { value: "unknown" } });
  expect(screen.getByText(/0 matches.*clear/)).toBeTruthy();
  fireEvent.change(search, { target: { value: "StOnE" } });
  expect(screen.getByText("1 match")).toBeTruthy();
  expect(screen.getByRole("link", { name: "Documentation" }).getAttribute("href")).toBe(entry.docs);
  await user.click(button(/Pebble/));
  expect(screen.getByText(/1.2.3.*321 bytes/)).toBeTruthy();
  expect(screen.getByText('./pebble "two words"')).toBeTruthy();
  expect(screen.getByText("API_TOKEN")).toBeTruthy();
  expect(screen.queryByText(/hidden-value/)).toBeNull();
  await user.click(button("Back"));
  expect((screen.getByLabelText("Search agents") as HTMLInputElement).value).toBe("StOnE");
  await user.click(button(/Pebble/));
  expect(change).toHaveBeenCalledTimes(1);
  await user.click(button("Install"));
  expect(screen.getByText("Downloading…")).toBeTruthy();
  const attempt = change.mock.lastCall?.[0];
  if (attempt?.action !== "download") throw new Error("Missing download");
  expect(attempt).toEqual({
    action: "download",
    key: entry.key,
    version: entry.version,
    requestId: expect.any(String),
  });
  act(() =>
    events.mock.lastCall?.[0]({
      name: "agents.setupOutput",
      data: { run: attempt.requestId, text: "Checking…" },
    }),
  );
  expect(screen.getByText("Checking…")).toBeTruthy();
  await user.click(button("Cancel"));
  expect(change).toHaveBeenLastCalledWith({
    action: "cancelDownload",
    requestId: attempt.requestId,
  });
  expect(screen.getByText("Download cancelled.")).toBeTruthy();
  await user.click(button("Install"));
  expect(change.mock.lastCall?.[0]).not.toEqual(attempt);
  await act(async () => finish(failed("Download verification failed.")));
  expect(screen.getByText("Download verification failed.")).toBeTruthy();
});

test("missing name, command and excess arguments each have a message", async () => {
  const source = sample([target]);
  const user = setupUser();
  render(
    <SourceProvider source={source}>
      <AgentsPage />
    </SourceProvider>,
  );
  await user.click(await screen.findByRole("button", { name: "Add agent" }));
  await user.click(screen.getByText("Use your own command"));
  fireEvent.change(screen.getByLabelText("Arguments"), { target: { value: "a\n".repeat(64) } });
  await user.click(button("Continue"));
  expect(screen.getByText(/Enter a name/)).toBeTruthy();
  expect(screen.getByText(/Enter a program name/)).toBeTruthy();
  expect(screen.getByText(/64 arguments/)).toBeTruthy();
});

test.each([false, true])(
  "change the program on the same registry agent, local %s",
  async (overridden) => {
    const acp = { auth: [], registry: { key: "future", version: "1.0.0", overridden } };
    const source = sample([{ ...target, state: "ready", message: null, acp }]);
    const change = vi.spyOn(source, "changeAcp").mockResolvedValue(ok({ id: "future" }));
    const { user } = renderApp({ source });
    act(() => openAgentSettings("future", undefined));
    await screen.findByText(overridden ? /Local command ·/ : /Registry program ·/);
    const program = overridden ? null : { command: "/opt/future", args: ["two words", '"quote"'] };
    if (program) {
      await user.click(button("Use your own command"));
      await user.click(button("Save command"));
      expect(screen.getByText(/Enter a program name/)).toBeTruthy();
      fireEvent.change(screen.getByLabelText("Command"), { target: { value: program.command } });
      fireEvent.change(screen.getByLabelText("Arguments"), {
        target: { value: program.args.join("\n") },
      });
      await user.click(button("Save command"));
    } else await user.click(button("Use registry program"));
    expect(change).toHaveBeenCalledWith({ action: "setProgram", id: "future", program });
  },
);

const pebble = {
  key: "pebble",
  name: "Pebble",
  version: "1.2.3",
  command: "./pebble",
  description: "",
  args: [],
  missing: false,
  download: {},
};

test.each(["review", "download"])(
  "Add agent reloads the registry after reconnecting during %s",
  async (stage) => {
    const features = ["custom-acp", "acp-downloads"];
    const { fake, source } = await liveSource({ state: connectedState(1, "1", features) });
    vi.spyOn(source, "listAgents").mockResolvedValue(ok([target]));
    const change = vi.spyOn(source, "changeAcp");
    const user = setupUser();
    render(
      <SourceProvider source={source}>
        <AgentsPage />
      </SourceProvider>,
    );
    await user.click(await screen.findByRole("button", { name: "Add agent" }));
    await act(async () => fake.replyTo("agents.acp", result({ entries: [pebble] })));
    await user.type(screen.getByLabelText("Search agents"), "peb");
    await user.click(button(/Pebble/));
    if (stage === "download") await user.click(button("Install"));
    await act(async () => {
      fake.setState({ ...onLocal, state: "not-running", connectedBefore: true });
      if (stage === "download")
        fake.replyTo("agents.acp", { outcome: "failure", reason: "connection_lost" });
    });
    expect(button("Install").disabled).toBe(true);
    await act(async () => {
      fake.setState(connectedState(2, "1", features));
      fake.subscribed(2, { epoch: "e2", seq: 1, reset: true, entities: [] });
    });
    expect(change.mock.calls.map(([call]) => call.action)).toEqual(
      stage === "download" ? ["registry", "download", "registry"] : ["registry", "registry"],
    );
    expect(button("Install").disabled).toBe(true);
    const entry = stage === "review" ? { ...pebble, command: "./new-pebble" } : pebble;
    await act(async () => fake.replyTo("agents.acp", result({ entries: [entry] }, 2)));
    if (stage === "review") {
      expect(screen.getByLabelText<HTMLInputElement>("Search agents").value).toBe("peb");
      await user.click(button(/Pebble/));
    }
    expect(screen.getByText(entry.command)).toBeTruthy();
    await user.click(button("Install"));
    const retry = change.mock.lastCall?.[0];
    expect(retry).toMatchObject({ action: "download", key: entry.key, version: entry.version });
    if (stage === "download") expect(retry).not.toEqual(change.mock.calls[1]?.[0]);
    await act(async () => fake.replyTo("agents.acp", result({ id: "future" }, 2)));
    expect(screen.queryByRole("dialog", { name: "Add agent" })).toBeNull();
  },
);

test("a successful download refreshes the list and opens the installed agent", async () => {
  const source = sample([target]);
  const entry = pebble;
  const list = vi.spyOn(source, "listAgents");
  const change = vi.spyOn(source, "changeAcp").mockImplementation(async (action) => {
    if (action.action === "registry") return ok({ entries: [entry] });
    list.mockResolvedValue(
      ok([
        {
          ...target,
          name: "Pebble",
          id: "acppebble",
          state: "ready",
          message: null,
          acp: {
            auth: [],
            registry: { key: entry.key, version: entry.version, overridden: false },
          },
        },
      ]),
    );
    return ok({ id: "acppebble" });
  });
  const { user } = renderApp({ source });
  act(() => openSettings("agents"));
  await user.click(await screen.findByRole("button", { name: "Add agent" }));
  await user.click(button(/Pebble/));
  await user.click(button("Install"));
  expect(await screen.findByText(/Registry program · pebble/)).toBeTruthy();
  expect(change).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("dialog", { name: "Add agent" })).toBeNull();
});

test("a computer with only custom ACP keeps its package and command options", async () => {
  const { source } = await liveSource({ state: connectedState(1, "1", ["custom-acp"]) });
  const pkg = {
    key: "pebble",
    name: "Pebble",
    version: "1.2.3",
    command: "uvx",
    description: "",
    args: ["pebble==1.2.3"],
    missing: false,
  };
  const change = vi
    .spyOn(source, "changeAcp")
    .mockResolvedValue(
      ok({ entries: [pkg, { ...pkg, key: "download", name: "Downloadable", download: {} }] }),
    );
  const user = setupUser();
  render(
    <SourceProvider source={source}>
      <AgentsPage />
    </SourceProvider>,
  );
  await user.click(await screen.findByRole("button", { name: "Add agent" }));
  expect(screen.queryByText("Downloadable")).toBeNull();
  expect(screen.getByText("Use your own command")).toBeTruthy();
  await user.click(button(/Pebble/));
  expect(button("Add")).toBeTruthy();
  expect(change).toHaveBeenCalledTimes(1);
});

test("an added agent warns before starting its private terminal and accepts a key", async () => {
  const { user, fake, run, output } = await pageWith(
    { ...target, id: "acpink", setup: undefined, acp: { auth: [] } },
    ["custom-acp", "acp-offers"],
  );
  await act(async () => fake.replyTo("agents.setupRuns", result({ runs: [] })));
  await user.click(button("Future"));
  await act(async () =>
    fake.replyTo(
      "agents.acpOffers",
      result({
        options: [],
        commands: [],
        known: false,
        auth: [{ id: "login", kind: "terminal", name: "Account terminal" }],
      }),
    ),
  );
  await user.click(button("Account terminal"));
  expect(screen.getByText(/Changing this shared sign-in/)).toBeTruthy();
  await user.click(button("Sign in"));
  expect(fake.requests.find((item) => item.method === "agents.setupStart")?.params).toEqual({
    agent: "acpink",
    action: "signIn",
    acpMethod: "login",
  });
  await act(async () => fake.replyTo("agents.setupStart", result({ run })));
  output("Choose an account");
  expect(screen.getByText("Choose an account")).toBeTruthy();
  await user.click(button("down"));
  expect(fake.requests.find((item) => item.method === "agents.setupInput")?.params).toEqual({
    run: run.id,
    key: "down",
  });
});

test("an agent ahead of the last check shows both versions without a warning or update", async () => {
  const source = sample([
    {
      ...target,
      version: "2.11.0",
      setup: sampleSetup,
      release: { latestVersion: "2.10.0", checkedAt: 1000, newer: false },
    },
  ]);
  const { user } = renderApp({ source });
  act(() => openSettings("agents"));
  await screen.findByText(/Last checked/);
  expect(screen.queryByText(/Update information unavailable/)).toBeNull();
  expect(screen.queryByRole("img", { name: "Update available" })).toBeNull();
  await user.click(button("Future"));
  await screen.findByText(/Installed 2.11.0 · Latest 2.10.0/);
  expect(screen.queryByRole("button", { name: "Update Future" })).toBeNull();
  expect(button("Sign in to Future")).toBeTruthy();
});

test("a signed-out agent offers a newer version alongside sign-in and keeps its row during checks", async () => {
  const source = sample([
    {
      ...target,
      version: "2.5.1",
      setup: sampleSetup,
      release: { latestVersion: "2.6.7", checkedAt: 1000, newer: true },
    },
  ]);
  const save = vi.spyOn(source, "updateSettings");
  const list = vi.spyOn(source, "listAgents");
  const start = vi.spyOn(source, "setupStart");
  const { user } = renderApp({ source });
  act(() => openSettings("agents"));
  const toggle = await screen.findByRole("switch", { name: "Check for agent updates" });
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  expect(screen.getByRole("img", { name: "Update available" })).toBeTruthy();
  expect(screen.getByText(/Last checked/)).toBeTruthy();
  const held = deferred<Outcome<readonly Agent[]>>();
  list.mockReturnValueOnce(held.promise);
  await user.click(button("Check again"));
  expect(list).toHaveBeenCalledWith(true, true);
  expect(screen.getByText("Checking for updates…")).toBeTruthy();
  expect(button("Future")).toBeTruthy();
  await act(async () => held.resolve(failed("Offline")));
  expect(screen.getByText(/Update information unavailable/)).toBeTruthy();
  await user.click(toggle);
  expect(save).toHaveBeenCalledWith({ checkAgentUpdates: false });
  await screen.findByText("Update checks are off.");
  expect(button("Check again").disabled).toBe(true);
  expect(screen.queryByRole("button", { name: "Update Future" })).toBeNull();
  await user.click(toggle);
  await screen.findByRole("button", { name: "Update Future" });
  await user.click(button("Future"));
  await screen.findByText(/Installed 2.5.1 · Latest 2.6.7/);
  expect(button("Sign in to Future")).toBeTruthy();
  await user.click(button("Update Future"));
  expect(start.mock.calls[0]?.[0]).toEqual({ agent: "future", action: "install" });
  expect(screen.getByText("Updating…")).toBeTruthy();
  await act(async () => vi.advanceTimersByTimeAsync(1600));
  expect(screen.queryByText("Update available")).toBeNull();
  expect(screen.getByText(/Installed 2.6.7/)).toBeTruthy();
});
