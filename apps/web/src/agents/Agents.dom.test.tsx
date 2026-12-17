import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SetupRun } from "@whaleshark/protocol";
import { describe, expect, test, vi } from "vite-plus/test";
import { SourceProvider, noCapabilities, type Agent, type Model } from "../sessions/data";
import { createMockSource, sampleAgents, sampleSettings } from "../sessions/mock";
import { failed, ok } from "../sessions/project-actions";
import { closeSettings, openSettings } from "../shell/overlays";
import { renderApp } from "../test/app";
import { agentButton, openPicker, pickerName } from "../test/composer-picker";
import { project, session } from "../test/sessions";
import { listAgents } from "../new-session/agents";
import { getHistory, showView } from "../history/history";
import { connectedState, liveSource, onLocal, result } from "../test/server";
import { AgentsPage } from "./Agents";
import { sampleSetup } from "./mock";

const target: Agent = {
  id: "future",
  name: "Future",
  state: "signed-out",
  version: "1.2",
  message: "Please sign in.",
  modes: null,
  capabilities: noCapabilities,
  setup: sampleSetup,
};
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>("button", { name });
const sample = (agents: readonly Agent[]) =>
  createMockSource({ projects: [project("p1")], sessions: [] }, { agents });

test("Settings and the palette show the machine’s agents in order, messages, versions and only offered actions, whose Cancel and Escape start nothing, and New session offers none", async () => {
  const source = sample([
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
  const start = vi.spyOn(source, "setupStart");
  const { user } = renderApp({ source });
  await waitFor(() => expect(pickerName()).toContain("Sample agent"));
  expect(screen.queryByRole("button", { name: /^(Sign in|Install|Update)/ })).toBeNull();

  await user.keyboard("{Control>}k{/Control}");
  const palette = await screen.findByRole("dialog", { name: "Command palette" });
  await user.click(within(palette).getByRole("combobox"));
  await user.paste("agent settings");
  await user.keyboard("{Enter}");
  const opened = within(await screen.findByRole("dialog", { name: "Agents" }));
  const outdated = "Sample agent, out of date";
  for (const cancel of [true, false]) {
    await user.click(await opened.findByRole("button", { name: `Update ${outdated}` }));
    const dialog = await screen.findByRole("dialog", { name: `Update ${outdated}` });
    await waitFor(() => expect(document.activeElement).toBe(button("Cancel")));
    expect(dialog.querySelector("pre")?.textContent).toBe("sample install");
    const docs = within(dialog).getByRole("link", { name: "From https://example.org/install" });
    expect(docs.getAttribute("target")).toBe("_blank");
    const followed = vi.fn();
    docs.addEventListener("click", (event) => {
      event.preventDefault();
      followed(docs.getAttribute("href"));
    });
    await user.click(docs);
    expect(followed).toHaveBeenCalledWith("https://example.org/install");
    if (cancel) await user.click(button("Cancel"));
    else await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: `Update ${outdated}` })).toBeNull(),
    );
  }
  expect(start).not.toHaveBeenCalled();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Agents" })).toBeNull());

  await user.click(button("Settings"));
  await user.click(await screen.findByRole("button", { name: "Agents" }));
  const page = within(await screen.findByRole("dialog", { name: "Agents" }));
  const rows = await page.findAllByRole("group");
  expect(rows.map((row) => row.getAttribute("aria-label"))).toEqual([
    ...sampleAgents.map((a) => a.name),
    "Claude Code",
    "Manual",
  ]);
  for (const [index, state] of [
    "Ready",
    "Ready",
    "Not installed",
    "Needs an update",
    "Signed out",
    "Unknown",
  ].entries()) {
    expect(within(rows[index]!).getByText(state)).toBeTruthy();
  }
  expect(within(rows[6]!).getByText("Please sign in.")).toBeTruthy();
  expect(within(rows[6]!).getByText("1.2")).toBeTruthy();
  expect(
    within(rows[6]!)
      .queryAllByRole("button")
      .map((each) => each.getAttribute("aria-label")),
  ).toEqual(["Claude Code settings and models"]);
  expect(page.getByRole("link", { name: "How to install Manual" }).getAttribute("href")).toBe(
    "https://example.org/how",
  );
  const reload = vi.spyOn(source, "listAgents").mockResolvedValueOnce(failed("Cannot check"));
  await user.click(page.getByRole("button", { name: "Check again" }));
  expect(await page.findByText("Cannot check")).toBeTruthy();
  await user.click(page.getByRole("button", { name: "Try again" }));
  expect(reload).toHaveBeenCalledTimes(2);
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
  const page = within(await screen.findByRole("dialog", { name: "Agents" }));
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
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Agents" })).toBeNull());
  expect(pickerName()).toContain("Future");
  await openPicker(user);
  expect(screen.queryByRole("note", { name: "Future problem" })).toBeNull();
  expect(field.value).toBe("Keep this");
});

async function pageWith(agent: Agent = target) {
  const { fake, source } = await liveSource();
  const user = userEvent.setup();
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
  for (const invalid of [
    "\x1b[A",
    "one\ntwo",
    "two\r",
    "three\u0085",
    "a\u2028b",
    "x\u2029",
    "😀".repeat(4097),
  ]) {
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

const missing: Agent = { ...target, state: "missing" };
async function begin(agent: Agent) {
  const context = await pageWith(agent);
  const { fake, user, run } = context;
  await act(async () => fake.replyTo("agents.setupRuns", result({ runs: [] })));
  await user.click(
    button(
      run.action === "signIn" ? /^Sign in / : agent.state === "outdated" ? /^Update / : /^Install /,
    ),
  );
  await user.click(button("Start"));
  expect(fake.requests[0]?.params).toStrictEqual({ agent: agent.id, action: run.action });
  return context;
}

test("an update can end before Start returns and only a post-run list may offer Sign in", async () => {
  const { fake, user, run, output, source } = await begin({ ...missing, state: "outdated" });
  void source.listAgents();
  act(() =>
    fake.emit({ kind: "event", connection: 1, name: "agents.setupChanged", data: { run } }),
  );
  output("done");
  act(() =>
    fake.emit({
      kind: "event",
      connection: 1,
      name: "agents.setupChanged",
      data: { run: { ...run, state: "succeeded", check: "signed-out", ended: 6, exitCode: 0 } },
    }),
  );
  await act(async () => fake.replyTo("agents.setupStart", result({ run })));
  expect(screen.getByText("Command: Succeeded (exit code 0)")).toBeTruthy();
  expect(screen.getByText("Future: Signed out")).toBeTruthy();
  expect(screen.getByText("done")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
  expect(fake.waiting()).toEqual(["agents.list", "agents.list"]);
  await act(async () => fake.replyTo("agents.list", result({ agents: [target] })));
  expect(screen.queryByRole("button", { name: /^Sign in / })).toBeNull();
  await act(async () =>
    fake.replyTo(
      "agents.list",
      result({
        agents: [
          {
            ...target,
            setup: { ...sampleSetup, signIn: { ...sampleSetup.signIn, command: "fresh login" } },
          },
        ],
      }),
    ),
  );
  await user.click(button("Sign in"));
  expect(screen.getByText("fresh login")).toBeTruthy();
  expect(fake.waiting()).toEqual([]);
});

test.each([
  ["failed", "outdated", "Failed (exit code 1)", "Needs an update"],
  ["timed-out", "unknown", "Timed out", "Unknown"],
] as const)(
  "the command can be %s with a %s check",
  async (state, check, resultText, stateText) => {
    const { fake, run } = await begin(missing);
    await act(async () => fake.replyTo("agents.setupStart", result({ run })));
    act(() =>
      fake.emit({
        kind: "event",
        connection: 1,
        name: "agents.setupChanged",
        data: {
          run: {
            ...run,
            state,
            check,
            ended: 9,
            exitCode: state === "timed-out" ? null : state === "failed" ? 1 : 0,
          },
        },
      }),
    );
    await act(async () =>
      fake.replyTo(
        "agents.list",
        result({ agents: [{ ...target, state: check, setup: { ...sampleSetup, signIn: null } }] }),
      ),
    );
    expect(screen.getByText("Command: " + resultText)).toBeTruthy();
    expect(screen.getByText("Future: " + stateText)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Sign in / })).toBeNull();
  },
);

test("closing an install keeps control until reconnect, which replaces output, handles a missing run and ignores stale data", async () => {
  const { fake, user, run, output } = await begin(missing);
  await act(async () => fake.replyTo("agents.setupStart", result({ run })));
  expect(screen.getByText(/Every device connected to forge sees the output/)).toBeTruthy();
  output("first");
  await user.keyboard("{Escape}");
  output(" second");
  await user.click(button("Installing…"));
  expect(screen.getByText("first second")).toBeTruthy();
  expect(button("Stop")).toBeTruthy();
  act(() => fake.setState(connectedState(2)));
  expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
  act(() => fake.setState(connectedState(3)));
  await act(async () => {
    fake.replyTo("agents.setupRuns", result({ runs: [] }, 2));
    fake.replyTo("agents.setupRuns", result({ runs: [{ ...run, text: "snapshot " }] }, 3));
    output("live", undefined, 3);
  });
  output("stale", undefined, 1);
  expect(screen.getByRole("region", { name: "Setup output" }).textContent).toBe("snapshot live");
  expect(screen.queryByLabelText("Type into Future")).toBeNull();
  act(() => fake.setState(connectedState(4)));
  const count = fake.waiting().filter((method) => method === "agents.list").length;
  await act(async () => fake.replyTo("agents.setupRuns", result({ runs: [] }, 4)));
  expect(screen.getByText(/result is unavailable/)).toBeTruthy();
  expect(fake.waiting().filter((method) => method === "agents.list")).toHaveLength(count + 1);
  expect(fake.waiting().filter((method) => method.startsWith("agents.setup"))).toEqual([]);
});

test("sign-in output is plain text whose link never opens itself, is lost on disconnect, and can restart from the matching summary", async () => {
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  const activate = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  const { fake, run, output, user } = await begin(target);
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
  await user.click(screen.getByLabelText("Type into Future"));
  await user.paste("unsent");
  act(() => fake.setState({ ...onLocal, state: "connecting" }));
  expect(screen.getByText(/connection was lost/)).toBeTruthy();
  expect(screen.queryByText("private")).toBeNull();
  expect(screen.queryByRole("link")).toBeNull();
  expect(screen.queryByLabelText("Type into Future")).toBeNull();
  act(() => fake.setState(connectedState(2)));
  const ended = { ...run, state: "stopped", check: "signed-out", ended: 8 };
  const runs = Array.from({ length: 8 }, (_, i) =>
    i === 4 ? ended : { ...ended, id: crypto.randomUUID(), state: "failed" },
  );
  await act(async () => fake.replyTo("agents.setupRuns", result({ runs }, 2)));
  expect(screen.getByText("Command: Stopped")).toBeTruthy();
  await act(async () => {
    while (fake.waiting().includes("agents.list"))
      fake.replyTo("agents.list", result({ agents: [target] }, 2));
  });
  await user.click(button("Sign in"));
  expect(button("Start").disabled).toBe(false);
  expect(fake.waiting().filter((method) => method.startsWith("agents.setup"))).toEqual([]);
});

test("another connection can watch an install and sees only status for a sign-in", async () => {
  const { user, fake, run, output } = await pageWith(missing);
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

test("a machine switch closes setup and reads the runs again on return", async () => {
  const { user, fake, run, output } = await begin(missing);
  await act(async () => fake.replyTo("agents.setupStart", result({ run })));
  output("original");
  const stop = button("Stop");
  act(() => fake.setState(connectedState(1, "0", [], "remote")));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByText("original")).toBeNull();
  await user.click(stop);
  expect(fake.waiting()).not.toContain("agents.setupStop");
  await act(async () => {
    fake.replyTo("agents.setupRuns", result({ runs: [] }));
    fake.replyTo("agents.list", result({ agents: [target] }));
  });
  await user.click(button(/^Sign in /));
  act(() => fake.setState(connectedState(2)));
  expect(screen.queryByRole("button", { name: "Start" })).toBeNull();
  expect(fake.waiting()).toContain("agents.setupRuns");
  expect(fake.waiting()).not.toContain("agents.setupStart");
});

test("an install elsewhere disables another install, and a racing start never retries on its own", async () => {
  const { fake, user, run } = await pageWith({ ...target, state: "unknown" });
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
  const full = [
    other,
    ...["one", "two", "three"].map((agent) => ({
      ...run,
      id: crypto.randomUUID(),
      agent,
      action: "signIn",
    })),
  ];
  await act(async () => fake.replyTo("agents.setupRuns", result({ runs: full })));
  expect(within(screen.getByRole("dialog")).getByText(/Four setups/)).toBeTruthy();
  expect(button("Start").disabled).toBe(true);
  act(() =>
    fake.emit({
      kind: "event",
      connection: 1,
      name: "agents.setupChanged",
      data: { run: { ...other, ended: 7, state: "succeeded", check: "ready" } },
    }),
  );
  await act(async () => fake.replyTo("agents.list", result({ agents: [target] })));
  expect(button("Start").disabled).toBe(false);
  expect(fake.waiting()).toEqual([]);
});

const providerAgent = {
  ...target,
  setup: {
    install: null,
    signIn: { command: "login <provider>", provider: true, docs: "https://example.org/docs" },
  },
};
test.each(["command", "provider", "connection"])(
  "approval is discarded after a change to %s",
  async (change) => {
    const install = change === "command" || change === "docs";
    const agent = install ? missing : providerAgent;
    const { fake, source, user } = await pageWith(agent);
    await act(async () => fake.replyTo("agents.setupRuns", result({ runs: [] })));
    const label = install ? /^Install / : /^Sign in /;
    await user.click(button(label));
    if (!install) await user.type(screen.getByLabelText("Provider"), "before");
    const old = button("Start");
    expect(old.disabled).toBe(false);
    const next = install
      ? {
          ...agent,
          setup: {
            ...sampleSetup,
            install: {
              ...sampleSetup.install,
              command: "other",
            },
          },
        }
      : {
          ...agent,
          setup: {
            install: null,
            signIn: {
              ...providerAgent.setup.signIn,
              provider: change !== "provider",
              command: "login <provider>",
            },
          },
        };
    if (change === "connection") {
      act(() => fake.setState(connectedState(2)));
      await act(async () => fake.replyTo("agents.setupRuns", result({ runs: [] }, 2)));
    } else act(() => listAgents(source));
    await act(async () =>
      fake.replyTo("agents.list", result({ agents: [next] }, change === "connection" ? 2 : 1)),
    );
    fireEvent.click(old);
    expect(fake.waiting()).not.toContain("agents.setupStart");
    expect(screen.queryByRole("dialog")).toBeNull();
    await user.click(button(label));
    if (change === "connection") {
      expect(screen.getByLabelText<HTMLInputElement>("Provider").value).toBe("");
      expect(button("Start").disabled).toBe(true);
    }
  },
);

test("commands and output mark hidden characters without changing the copied text", async () => {
  const command = "demo \u202Ehidden\u200B";
  const { user, run, fake, output } = await pageWith({
    ...missing,
    setup: { install: { ...sampleSetup.install, command }, signIn: null },
  });
  await act(async () => fake.replyTo("agents.setupRuns", result({ runs: [] })));
  expect(button("Install Future").textContent).toBe("Install");
  await user.click(button("Install Future"));
  const marks = () =>
    Array.from(document.querySelectorAll("[data-hidden-character]"), (el) =>
      el.getAttribute("data-hidden-character"),
    );
  expect(document.querySelector("pre")?.textContent).toBe(command);
  expect(marks()).toEqual(["U+202E", "U+200B"]);
  await user.click(button("Start"));
  await act(async () => fake.replyTo("agents.setupStart", result({ run })));
  const text = command + "\nline\u001b\t\u0085";
  output(text);
  expect(document.querySelector("pre")?.textContent).toBe(text);
  expect(marks()).toEqual(["U+202E", "U+200B", "U+001B", "U+0009", "U+0085"]);
});

test("going back or forward by keyboard or mouse asks before leaving a sign-in", async () => {
  const source = createMockSource(
    { projects: [project("p1")], sessions: [session("a", { title: "Alpha" })] },
    { agents: [target] },
  );
  const stop = vi.spyOn(source, "setupStop");
  const { user } = renderApp({ source });
  const gettingStarted = () => act(() => showView({ kind: "start" }));
  gettingStarted();
  await user.click(screen.getByRole("button", { name: /^Alpha,/ }));
  gettingStarted();
  await user.click(screen.getByRole("button", { name: /^Alpha,/ }));
  await user.click(button("Go back"));
  await user.click(await screen.findByRole("button", { name: "Sign in to Future" }));
  await user.click(button("Start"));
  await screen.findByLabelText("Type into Future");
  const before = getHistory();
  for (const leave of [
    () => user.keyboard("{Alt>}{ArrowLeft}{/Alt}"),
    () => user.keyboard("{Alt>}{ArrowRight}{/Alt}"),
    async () => fireEvent.mouseUp(document.body, { button: 3 }),
    async () => fireEvent.mouseUp(document.body, { button: 4 }),
  ]) {
    await leave();
    expect(getHistory()).toBe(before);
    expect(screen.getByRole("dialog", { name: "Stop signing in?" })).toBeTruthy();
    await user.click(button("Keep signing in"));
    expect(button("Stop").disabled).toBe(false);
  }
  expect(stop).not.toHaveBeenCalled();
});

test("closing during Stop keeps control and shows the server's refusal or timeout", async () => {
  const { user, run, fake } = await begin(target);
  await act(async () => fake.replyTo("agents.setupStart", result({ run })));
  for (const [reply, message] of [
    [{ outcome: "error", code: "invalid_params", message: "Rejected" }, "Rejected"],
    [{ outcome: "failure", reason: "timeout" }, "did not answer in time"],
  ] as const) {
    await user.click(button("Stop"));
    await user.keyboard("{Escape}");
    await act(async () => fake.replyTo("agents.setupStop", reply));
    expect(screen.getByRole("alert").textContent).toContain(message);
    expect(button("Stop").disabled).toBe(false);
    expect(screen.getByLabelText("Type into Future")).toBeTruthy();
  }
});

test("a disconnect before Start replies still shows the matching stopped sign-in", async () => {
  const { fake, run, output } = await begin(target);
  act(() =>
    fake.emit({ kind: "event", name: "agents.setupChanged", connection: 1, data: { run } }),
  );
  output("private", "https://example.org/private");
  act(() => fake.setState({ ...onLocal, state: "connecting" }));
  act(() => fake.setState(connectedState(2)));
  await act(async () => {
    fake.replyTo(
      "agents.setupRuns",
      result({ runs: [{ ...run, state: "stopped", ended: 8, check: "signed-out" }] }, 2),
    );
    fake.replyTo("agents.setupStart", result({ run }));
  });
  expect(screen.getByText(/connection was lost/)).toBeTruthy();
  expect(screen.getByText("Command: Stopped")).toBeTruthy();
  expect(screen.queryByText("private")).toBeNull();
  expect(screen.queryByRole("link")).toBeNull();
  expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Start" })).toBeNull();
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
async function piDialog(agent = piAgent) {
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
test("Pi defaults to account login when available", async () => {
  const { user, fake } = await piDialog();
  expect(screen.queryByText(/Pi's own sign-in/)).toBeNull();
  expect(document.querySelector("pre")).toBeNull();
  const picker = screen.getByRole("combobox", { name: "Provider" });
  await user.click(picker);
  await user.click(await screen.findByRole("option", { name: "first" }));
  expect(screen.getByLabelText<HTMLInputElement>("Account").checked).toBe(true);
  expect(screen.queryByText("Remove provider")).toBeNull();
  await user.click(button("Start"));
  expect(fake.requests[0]?.params).toEqual({ agent: "pi", action: "signIn", provider: "first" });
});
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
test("adding a Pi provider starts key login immediately", async () => {
  const { user, fake } = await piDialog();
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

test("an adapter can offer a provider picker without provider management", async () => {
  const { user, fake } = await pageWith({
    ...target,
    setup: {
      install: null,
      signIn: {
        command: "example login <provider>",
        provider: true,
        docs: null,
        providerMethods: { canAdd: false, apiKeyCommand: "example key <provider>" },
      },
    },
  });
  await act(async () => fake.replyTo("agents.setupRuns", result({ runs: [] })));
  await user.click(button(/^Sign in /));
  expect(fake.requests[0]?.params).toEqual({ agent: target.id, action: "list" });
  await act(async () => fake.replyTo("agents.setupProviders", result({ providers: [studio] })));
  await user.click(screen.getByRole("combobox", { name: "Provider" }));
  await user.click(await screen.findByRole("option", { name: "studio" }));
  expect(document.querySelector("pre")).toBeNull();
  expect(screen.queryByText("Add a provider")).toBeNull();
  expect(screen.queryByText("Remove provider")).toBeNull();
});

describe("an agent's settings and models", () => {
  const readyAgent = (id: string, name: string): Agent => ({
    id,
    name,
    state: "ready",
    version: null,
    message: null,
    modes: [{ mode: "ask", enforcedBy: "agent" }],
    capabilities: { ...noCapabilities, models: true },
  });
  const model = (id: string, name: string, isDefault = false): Model => ({
    id,
    name,
    description: null,
    isDefault,
    levels: [],
  });

  function app(newSessionAgent: typeof sampleSettings.newSessionAgent = null) {
    const source = createMockSource(
      {
        projects: [project("p1", "alpha")],
        sessions: [],
        settings: { ...sampleSettings, newSessionAgent },
      },
      {
        agents: [readyAgent("claudecode", "Claude Code"), readyAgent("codex", "Codex")],
        models: {
          claudecode: [model("opus", "Opus", true), model("sonnet", "Sonnet")],
          codex: [model("large", "Large", true), model("small", "Small")],
        },
      },
    );
    return {
      start: vi.spyOn(source, "startSession"),
      update: vi.spyOn(source, "updateSettings"),
      ...renderApp({ source }),
    };
  }

  async function codexDetail(user: ReturnType<typeof app>["user"]) {
    act(() => openSettings("agents"));
    const page = within(await screen.findByRole("dialog", { name: "Agents" }));
    await user.click(await page.findByRole("button", { name: "Codex settings and models" }));
    await page.findByRole("switch", { name: "Show Small in the picker" });
    return page;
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

  test("a hidden model leaves the picker and comes back in its saved place", async () => {
    const { user, update, source } = app();
    const page = await codexDetail(user);
    expect(page.getByText("2 models, 2 shown, 0 favorites")).toBeTruthy();
    await user.click(page.getByRole("switch", { name: "Show Small in the picker" }));
    expect(update).toHaveBeenLastCalledWith({ agentPreferences: { codex: { hidden: ["small"] } } });
    await page.findByText("2 models, 1 shown, 0 favorites");
    await user.click(page.getByRole("button", { name: "Actions for Small" }));
    await user.click(await screen.findByRole("menuitem", { name: "Move up" }));
    await waitFor(() =>
      expect(source.getState()?.settings?.agentPreferences).toEqual({
        codex: { hidden: ["small"], order: ["small", "large"] },
      }),
    );
    let picker = await pickerOutsideSettings(user);
    await user.click(picker.getByRole("button", { name: "Codex" }));
    expect(picker.queryByRole("button", { name: /^Small/ })).toBeNull();
    expect(picker.getByRole("button", { name: /^Large/ })).toBeTruthy();
    const shownAgain = await codexDetail(user);
    await user.click(shownAgain.getByRole("button", { name: "Show all" }));
    picker = await pickerOutsideSettings(user);
    await user.click(picker.getByRole("button", { name: "Codex" }));
    const rows = picker
      .getAllByRole("button", { name: /^(Small|Large)/ })
      .map((row) => row.textContent);
    expect(rows).toEqual([expect.stringMatching(/^Small/), expect.stringMatching(/^Large/)]);
  });

  test("an added model shows as added, refuses a duplicate, and starts a session", async () => {
    const { user, update, start } = app();
    const page = await codexDetail(user);
    await fill(user, page.getByRole("textbox", { name: "Model id for Codex" }), "small");
    await user.click(page.getByRole("button", { name: "Add" }));
    expect(page.getByRole("alert").textContent).toBe("The agent already lists this model.");
    await user.clear(page.getByRole("textbox", { name: "Model id for Codex" }));
    await fill(user, page.getByRole("textbox", { name: "Model id for Codex" }), "fresh-1");
    await fill(user, page.getByRole("textbox", { name: "Display name, optional" }), "Fresh");
    await user.click(page.getByRole("button", { name: "Add" }));
    expect(update).toHaveBeenLastCalledWith({
      agentPreferences: { codex: { added: [{ id: "fresh-1", name: "Fresh" }] } },
    });
    await page.findByRole("switch", { name: "Show Fresh in the picker" });
    expect(page.getByText("Added")).toBeTruthy();
    const picker = await pickerOutsideSettings(user);
    await user.click(picker.getByRole("button", { name: "Codex" }));
    await user.click(picker.getByRole("button", { name: /^Fresh/ }));
    await fill(user, screen.getByRole("textbox", { name: "Message" }), "hello");
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(start).toHaveBeenCalled());
    expect(start.mock.calls[0]![0]).toMatchObject({ agent: "codex", model: "fresh-1" });
    expect(await start.mock.results[0]!.value).toMatchObject({ outcome: "started" });
  });

  test("a turned-off agent leaves the picker until turned on, and the default agent cannot be turned off", async () => {
    const { user } = app({
      agent: "claudecode",
      model: "sonnet",
      thinkingLevel: null,
      fast: false,
    });
    const page = await codexDetail(user);
    const large = page.getByText("Large").closest("li")!;
    expect(within(large as HTMLElement).getByText("Agent's default")).toBeTruthy();
    expect(page.queryByText("Default", { exact: true })).toBeNull();
    await user.click(page.getByRole("switch", { name: "Turned on" }));
    await page.findByText("Turned off");
    let picker = await pickerOutsideSettings(user);
    expect(picker.queryByRole("button", { name: "Codex" })).toBeNull();
    expect(picker.getByRole("button", { name: "Claude Code" })).toBeTruthy();
    const again = await codexDetail(user);
    await user.click(again.getByRole("switch", { name: "Turned on" }));
    picker = await pickerOutsideSettings(user);
    expect(picker.getByRole("button", { name: "Codex" })).toBeTruthy();
    act(() => openSettings("agents"));
    const agents = within(await screen.findByRole("dialog", { name: "Agents" }));
    await user.click(agents.getByRole("button", { name: "Claude Code settings and models" }));
    const claude = within(agents.getByRole("group", { name: "Claude Code" }));
    expect(claude.getByRole("switch", { name: "Turned on" }).hasAttribute("data-disabled")).toBe(
      true,
    );
    expect(claude.getByText(/is the default for new sessions/)).toBeTruthy();
  });

  test("Advanced is closed at first, keeps a refused variable in its form with the reason, and keeps plain variables in full and secret ones by name only", async () => {
    const { user, update, source } = app();
    update.mockResolvedValueOnce(failed("The server refused the variable."));
    const setSecret = vi.spyOn(source, "setAgentSecret");
    const page = await codexDetail(user);
    const advanced = page.getByText("Advanced").closest("details")!;
    expect(advanced.open).toBe(false);
    await user.click(page.getByText("Advanced"));
    const variables = within(page.getByRole("region", { name: "Environment variables" }));

    await user.click(variables.getByRole("button", { name: "Add variable" }));
    let form = within(variables.getByRole("form", { name: "New variable" }));
    await fill(user, form.getByRole("textbox", { name: "Name" }), "REGION");
    await fill(user, form.getByRole("textbox", { name: "Value" }), "eu west");
    await user.click(form.getByRole("button", { name: "Save" }));
    expect((await variables.findByRole("alert")).textContent).toBe(
      "The server refused the variable.",
    );
    expect(variables.getByRole("form", { name: "New variable" })).toBeTruthy();
    await user.click(form.getByRole("button", { name: "Save" }));
    expect(update).toHaveBeenLastCalledWith({
      agentPreferences: { codex: { env: [{ name: "REGION", value: "eu west" }] } },
    });
    await variables.findByText("eu west");

    await user.click(variables.getByRole("button", { name: "Add variable" }));
    form = within(variables.getByRole("form", { name: "New variable" }));
    await fill(user, form.getByRole("textbox", { name: "Name" }), "SERVICE_TOKEN");
    await user.click(form.getByRole("switch", { name: "Secret" }));
    await fill(user, form.getByLabelText("Secret value"), "abc");
    await user.click(form.getByRole("button", { name: "Save" }));
    expect(form.getByRole("alert").textContent).toBe(
      "A secret value needs at least four characters.",
    );
    expect(setSecret).not.toHaveBeenCalled();
    await fill(user, form.getByLabelText("Secret value"), "-token");
    await user.click(form.getByRole("button", { name: "Save" }));
    expect(setSecret).toHaveBeenLastCalledWith("codex", "SERVICE_TOKEN", "abc-token");
    await variables.findByText("Saved");
    expect(page.queryByText(/abc-token/)).toBeNull();
    expect(variables.getByRole("button", { name: "Replace SERVICE_TOKEN" })).toBeTruthy();

    await user.click(variables.getByRole("switch", { name: "SERVICE_TOKEN is secret" }));
    expect(setSecret).toHaveBeenLastCalledWith("codex", "SERVICE_TOKEN", null);
    form = within(await variables.findByRole("form", { name: "New variable" }));
    expect(form.getByRole<HTMLInputElement>("textbox", { name: "Name" }).value).toBe(
      "SERVICE_TOKEN",
    );
    expect(form.getByRole<HTMLInputElement>("textbox", { name: "Value" }).value).toBe("");
    expect(variables.queryByText("Saved")).toBeNull();

    await user.click(form.getByRole("button", { name: "Cancel" }));
    await user.click(variables.getByRole("button", { name: "Remove REGION" }));
    await waitFor(() =>
      expect(source.getState()?.settings?.agentPreferences?.codex?.env).toBeUndefined(),
    );
  });

  test("saving a variable checks the agent again, so the picker shows it ready with its models", async () => {
    const { user, source } = app();
    const claude = readyAgent("claudecode", "Claude Code");
    const signedOut: Agent = {
      ...readyAgent("codex", "Codex"),
      state: "signed-out",
      message: "Set CODEX_TOKEN to sign in.",
    };
    const list = vi.spyOn(source, "listAgents").mockResolvedValue(ok([claude, signedOut]));
    const models = vi.spyOn(source, "listModels");
    act(() => openSettings("agents"));
    const page = within(await screen.findByRole("dialog", { name: "Agents" }));
    await user.click(await page.findByRole("button", { name: "Codex settings and models" }));
    await user.click(page.getByText("Advanced"));
    const variables = within(page.getByRole("region", { name: "Environment variables" }));
    await user.click(variables.getByRole("button", { name: "Add variable" }));
    const form = within(variables.getByRole("form", { name: "New variable" }));
    await fill(user, form.getByRole("textbox", { name: "Name" }), "CODEX_TOKEN");
    await fill(user, form.getByRole("textbox", { name: "Value" }), "good");
    list.mockClear();
    list.mockResolvedValue(ok([claude, readyAgent("codex", "Codex")]));
    await user.click(form.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(list).toHaveBeenCalledWith(true));
    expect(variables.getByText("good")).toBeTruthy();
    expect(models).toHaveBeenCalledWith("codex");

    const picker = await pickerOutsideSettings(user);
    await user.click(picker.getByRole("button", { name: "Codex" }));
    expect(picker.queryByRole("note", { name: "Codex problem" })).toBeNull();
    expect(await picker.findByText("Large")).toBeTruthy();
  });
});
