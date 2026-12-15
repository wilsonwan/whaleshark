import { fakeMachines, forgeId, sshSummary } from "../test/machines";
import { createWorkspace } from "../machines/workspace";
import { renderApp } from "../test/app";
import { readDesktop } from "../desktop/desktop";
import { createServerSource } from "../sessions/server-source";
import { fakeServer } from "../test/server";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vite-plus/test";
import { SourceProvider, type SessionSource } from "../sessions/data";
import { createMockSource } from "../sessions/mock";
import { failed, ok, type Outcome } from "../sessions/project-actions";
import { project } from "../test/sessions";
import { deferred } from "../test/agents";
import { connectedState, liveSource, onLocal, result } from "../test/server";
import { McpPage } from "./McpPage";
import { sampleDirectory } from "./mock";
import { stale, uncertain, unsupported } from "./source";

const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const click = (name: string) => fireEvent.click(button(name));
const input = (name: string) => screen.getByLabelText<HTMLInputElement>(name);
const type = (name: string, value: string) => fireEvent.change(input(name), { target: { value } });
const sample = () => createMockSource({ projects: [project("p1")], sessions: [] });
async function mount(source: SessionSource = sample()) {
  const change = vi.spyOn(source, "changeMcp");
  const view = render(
    <SourceProvider source={source}>
      <McpPage />
    </SourceProvider>,
  );
  await screen.findByRole("button", { name: "Add server" });
  return { ...view, change, source };
}
async function closed() {
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
}

test("Add preserves argument boundaries, rejects a whole invalid paste and shows hidden characters before saving", async () => {
  const { change } = await mount();
  click("Add server");
  type("Server name", "BAD");
  click("Review definition");
  expect(input("Server name").getAttribute("aria-describedby")).toBeTruthy();
  type("Server name", "read");
  type("Command", "/bin/sample");
  fireEvent.paste(input("Command"), { clipboardData: { getData: () => "a\nb" } });
  expect(input("Command").value).toBe("/bin/sample");
  click("Add argument");
  type("Argument 1", "  a b  ");
  click("Add argument");
  type("Argument 2", "x\u202e\u200b");
  click("Add variable");
  type("Variable 1 name", "X");
  type("Variable 1 value", "a\tb");
  click("Add secret variable");
  type("Variable 2 name", "KEY");
  click("Review definition");
  const dialog = screen.getByRole("dialog");
  expect(
    [...dialog.querySelectorAll("[data-hidden-character]")].map((el) =>
      el.getAttribute("data-hidden-character"),
    ),
  ).toEqual(["U+202E", "U+200B", "U+0009"]);
  expect(change).not.toHaveBeenCalled();
  click("Back to edit");
  type("Server name", "read2");
  expect(screen.queryByText("Confirm and save")).toBeNull();
  click("Review definition");
  click("Confirm and save");
  await closed();
  expect(change.mock.calls[0]?.[1]).toEqual({
    method: "mcp.add",
    params: {
      name: "read2",
      enabled: false,
      transport: {
        kind: "command",
        command: "/bin/sample",
        args: ["  a b  ", "x\u202e\u200b"],
        env: { X: "a\tb" },
        secretEnv: ["KEY"],
      },
    },
  });
  expect(button("Set Environment variable KEY for read2")).toBeTruthy();
});
test("HTTP edit shows both origins, retained keys and the remedy even for an unset header", async () => {
  const source = sample();
  await source.changeMcp!(
    { directory: source.getState()!.mcp!, connection: source.getConnection() },
    {
      method: "mcp.update",
      params: {
        id: "tasks",
        transport: {
          kind: "http",
          url: "https://localhost/tasks",
          auth: "oauth",
          headers: {},
          secretHeaders: ["X-Key"],
          clientId: "manual",
        },
      },
    },
  );
  const { change } = await mount(source);
  click("Edit tasks");
  type("URL", "https://LOCALHOST:8844/a/../b");
  click("Review definition");
  const dialog = screen.getByRole("dialog");
  for (const value of [
    "https://localhost:443",
    "https://localhost:8844",
    "https://localhost:8844/b",
    "X-Key",
    "unreadable",
    "clientSecret",
  ])
    expect(dialog.textContent).toContain(value);
  expect(change).not.toHaveBeenCalled();
  click("Confirm and save");
  await closed();
  expect(change.mock.calls[0]?.[1]).toEqual({
    method: "mcp.update",
    params: {
      id: "tasks",
      transport: {
        kind: "http",
        url: "https://localhost:8844/b",
        auth: "oauth",
        headers: {},
        secretHeaders: ["X-Key"],
        clientId: "manual",
      },
    },
  });
  click("Set OAuth client secret clientSecret for tasks");
  type("OAuth client secret clientSecret", "made-for-test");
  click("Save credential");
  await closed();
  expect(change.mock.calls[1]?.[1]).toEqual({
    method: "mcp.setSecret",
    params: { id: "tasks", kind: "oauth", name: "clientSecret", value: "made-for-test" },
  });
});
test("secret inputs discard invalid pastes, cancellation, submission, replacement and clear separately", async () => {
  const { change, source, unmount } = await mount();
  click("Set Environment variable KEY for docs");
  const field = input("Environment variable KEY");
  expect(field.type).toBe("password");
  expect(field.autocomplete).toBe("off");
  fireEvent.paste(field, { clipboardData: { getData: () => "x\ny" } });
  expect(field.value).toBe("");
  type("Environment variable KEY", "temporary");
  click("Cancel");
  expect(field.value).toBe("");
  expect(change).not.toHaveBeenCalled();
  click("Set Environment variable KEY for docs");
  const password = input("Environment variable KEY");
  expect(password.value).toBe("");
  type("Environment variable KEY", "fixture-only");
  click("Save credential");
  expect(password.value).toBe("");
  await closed();
  expect(change.mock.calls[0]?.[1]).toEqual({
    method: "mcp.setSecret",
    params: { id: "docs", kind: "env", name: "KEY", value: "fixture-only" },
  });
  expect(JSON.stringify(source.getState())).not.toContain("fixture-only");
  click("Replace Environment variable KEY for docs");
  expect(input("Environment variable KEY").value).toBe("");
  type("Environment variable KEY", "second");
  change.mockResolvedValueOnce(ok(undefined));
  click("Save credential");
  await closed();
  click("Clear Environment variable KEY for docs");
  expect(change).toHaveBeenCalledTimes(2);
  click("Confirm clearing");
  await closed();
  expect(change.mock.calls[2]?.[1]).toEqual({
    method: "mcp.setSecret",
    params: { id: "docs", kind: "env", name: "KEY", value: null },
  });
  click("Set Environment variable KEY for docs");
  const last = input("Environment variable KEY");
  type("Environment variable KEY", "disposable");
  unmount();
  expect(last.value).toBe("");
});
test("failure requires fresh input, a duplicate click does not issue another request", async () => {
  const { change } = await mount();
  const pending = deferred<Outcome<void>>();
  change.mockReturnValueOnce(pending.promise);
  click("Set Environment variable KEY for docs");
  type("Environment variable KEY", "discard");
  click("Save credential");
  click("Save credential");
  expect(change).toHaveBeenCalledTimes(1);
  expect(input("Environment variable KEY").value).toBe("");
  await act(async () => pending.resolve(failed("Try again")));
  expect(screen.getByRole("alert").textContent).toContain("Try again");
  click("Save credential");
  expect(change).toHaveBeenCalledTimes(1);
  expect(input("Environment variable KEY").value).toBe("");
});
test("Escape returns focus to the opener, removal is explicit and clears switches", async () => {
  const user = userEvent.setup();
  const { source, change } = await mount();
  const opener = button("Remove docs");
  await user.click(opener);
  await user.keyboard("{Escape}");
  await closed();
  await waitFor(() => expect(document.activeElement).toBe(opener));
  expect(change).not.toHaveBeenCalled();
  await user.keyboard("{Enter}");
  expect(screen.getByRole("dialog").textContent).toMatch(/credentials and project/);
  click("Confirm removal");
  await closed();
  expect(change.mock.calls[0]?.[1]).toEqual({ method: "mcp.remove", params: { id: "docs" } });
  expect(source.getState()?.mcp?.switches).toEqual([]);
});
test("offers require review, identify the scope and use only capable agents", async () => {
  const { change } = await mount();
  const user = userEvent.setup();
  fireEvent.click(screen.getByRole("switch", { name: "Offer docs to sessions by default" }));
  expect(change).not.toHaveBeenCalled();
  click("Confirm access");
  await closed();
  expect(change.mock.calls[0]?.[1]).toEqual({
    method: "mcp.update",
    params: { id: "docs", enabled: true },
  });
  const group = within(screen.getByRole("group", { name: "docs" }));
  fireEvent.click(group.getByText(/Projects and agents/));
  expect((await group.findAllByText(/Cannot use relayed servers/)).length).toBeGreaterThan(0);
  const buttons = group.getAllByRole("button", { name: "Off" });
  group.getAllByRole("button", { name: "On" })[0]!.focus();
  await user.keyboard("{ArrowRight}");
  expect(document.activeElement).toBe(buttons[0]);
  await user.keyboard("{Enter}");
  expect(screen.getByRole("dialog").textContent).toContain("project");
  click("Confirm access");
  await closed();
  expect(change.mock.calls[1]?.[1]).toEqual({
    method: "mcp.setSwitch",
    params: { server: "docs", id: "p1", scope: "project", on: false },
  });
  fireEvent.click(group.getAllByRole("button", { name: "Default" })[0]!);
  expect(change).toHaveBeenCalledTimes(2);
  click("Confirm access");
  await closed();
  expect(change.mock.calls[2]?.[1]).toMatchObject({ params: { on: null } });
  fireEvent.click(group.getAllByRole("button", { name: "On" })[1]!);
  click("Confirm access");
  await closed();
  expect(change.mock.calls[3]?.[1]).toMatchObject({
    params: { id: "sample-ready", scope: "agent", on: true },
  });
});
test("a live edit invalidates a review and disconnect discards credentials", async () => {
  const directory = sampleDirectory();
  const { fake, source } = await liveSource({
    entities: [{ kind: "mcp", id: "machine", seq: 1, data: directory }],
  });
  const { change } = await mount(source);
  click("Edit docs");
  type("Server name", "rename");
  click("Review definition");
  const updated = sampleDirectory();
  updated.servers[0]!.name = "other";
  act(() => fake.changed(1, "e1", 1, 2, [{ kind: "mcp", id: "machine", seq: 2, data: updated }]));
  expect(screen.getByRole("alert").textContent).toContain(stale);
  click("Reload");
  click("Set Environment variable KEY for other");
  const password = input("Environment variable KEY");
  type("Environment variable KEY", "ephemeral");
  act(() => fake.setState({ state: "connecting", ...onLocal }));
  expect(password.value).toBe("");
  expect(change).not.toHaveBeenCalled();
  act(() => fake.setState(connectedState(2)));
  expect(screen.queryByRole("dialog")).toBeNull();
  source.close();
});
test("unknown methods disable only that action, uncertain changes never replay", async () => {
  const { change } = await mount();
  change.mockResolvedValueOnce(failed(unsupported, "unknown_method"));
  click("Remove docs");
  click("Confirm removal");
  await closed();
  expect(button("Remove tasks").disabled).toBe(true);
  expect(button("Edit docs").disabled).toBe(false);
  change.mockResolvedValueOnce(failed(uncertain, "uncertain"));
  click("Clear Environment variable KEY for docs");
  click("Confirm clearing");
  await closed();
  expect(screen.getByText(uncertain)).toBeTruthy();
  expect(change).toHaveBeenCalledTimes(2);
});
test("sign-in only uses the bridge, cancels on exit and signs out explicitly", async () => {
  const { change, unmount } = await mount();
  click("Sign in to tasks");
  expect(change).not.toHaveBeenCalled();
  click("Start sign-in");
  expect(screen.getByRole("status").textContent).toContain("Continue in your browser");
  const attempt = change.mock.calls[0]![1];
  if (attempt.method !== "signIn") throw Error();
  click("Cancel");
  expect(attempt.signal.aborted).toBe(true);
  await closed();
  click("Sign out of tasks");
  expect(change).toHaveBeenCalledTimes(1);
  click("Confirm sign out");
  await closed();
  expect(change.mock.calls[1]?.[1]).toEqual({ method: "mcp.signOut", params: { server: "tasks" } });
  click("Sign in to tasks");
  click("Start sign-in");
  const last = change.mock.calls[2]![1];
  if (last.method !== "signIn") throw Error();
  unmount();
  expect(last.signal.aborted).toBe(true);
});
test("older and empty servers, hostile credential errors and checked calls", async () => {
  const { fake, source } = await liveSource();
  render(
    <SourceProvider source={source}>
      <McpPage />
    </SourceProvider>,
  );
  expect(screen.getByText(/Update the server on/)).toBeTruthy();
  act(() =>
    fake.changed(1, "e1", 1, 2, [
      { kind: "mcp", id: "machine", seq: 2, data: { servers: [], switches: [] } },
    ]),
  );
  expect(screen.getByText("No servers configured.")).toBeTruthy();
  act(() =>
    fake.changed(1, "e1", 2, 3, [{ kind: "mcp", id: "machine", seq: 3, data: sampleDirectory() }]),
  );
  click("Set Environment variable KEY for docs");
  type("Environment variable KEY", "echo-fixture");
  click("Save credential");
  expect(fake.requests.at(-1)?.options).toEqual({ connection: 1 });
  await act(async () =>
    fake.replyTo("mcp.setSecret", {
      outcome: "error",
      code: "echo-fixture",
      message: "echo-fixture",
    }),
  );
  expect(document.body.textContent).not.toContain("echo-fixture");
  expect(input("Environment variable KEY").value).toBe("");
  type("Environment variable KEY", "another");
  click("Save credential");
  await act(async () => fake.replyTo("mcp.setSecret", result({})));
  await closed();
  source.close();
});

test("sign-in through the desktop interface filters progress, expires, retries and cancels on replacement", async () => {
  const fake = fakeServer(connectedState(1));
  const attempts = [deferred<string>(), deferred<string>(), deferred<string>()];
  let index = 0;
  const start = vi.fn(() => attempts[index++]!.promise);
  const cancel = vi.fn(),
    off = vi.fn();
  let progress: (value: unknown) => void = () => {};
  const desktop = readDesktop({
    mcpSignIn: {
      start,
      cancel,
      onProgress(listener: typeof progress) {
        progress = listener;
        return off;
      },
    },
  });
  const source = createServerSource(fake.server, true, undefined, "local", desktop.mcpSignIn);
  await act(async () => {
    await Promise.resolve();
  });
  const directory = sampleDirectory();
  await act(async () =>
    fake.subscribed(1, {
      epoch: "e",
      reset: true,
      seq: 1,
      entities: [{ kind: "mcp", id: "machine", seq: 1, data: directory }],
    }),
  );
  await mount(source);
  click("Sign in to tasks");
  click("Start sign-in");
  expect(start).toHaveBeenCalledExactlyOnceWith("local", "tasks");
  act(() =>
    progress({ machine: "local", server: "tasks", stage: "confirming", url: "never-visible" }),
  );
  expect(screen.getByRole("status").textContent).toContain("issuer");
  act(() =>
    progress({ machine: "local", server: "tasks", stage: "waiting", code: "never-visible" }),
  );
  expect(screen.getByRole("status").textContent).toContain("Continue in your browser");
  expect(document.body.textContent).not.toContain("never-visible");
  await act(async () => attempts[0]!.resolve("timed_out"));
  expect(screen.getByRole("alert").textContent).toContain("expired");
  click("Start sign-in");
  await act(async () => attempts[1]!.resolve("signed_in"));
  await closed();
  expect(screen.getByText("Sign-in complete.")).toBeTruthy();
  expect(screen.getByText("Needs sign-in")).toBeTruthy();
  click("Sign in to tasks");
  click("Start sign-in");
  const next = sampleDirectory();
  next.servers[1]!.name = "renamed";
  act(() => fake.changed(1, "e", 1, 2, [{ kind: "mcp", id: "machine", seq: 2, data: next }]));
  expect(cancel).toHaveBeenCalledExactlyOnceWith("local", "tasks");
  expect(off).toHaveBeenCalledTimes(3);
  await act(async () => attempts[2]!.resolve("signed_in"));
  expect(screen.getByRole("alert").textContent).toContain(stale);
  expect(fake.waiting().filter((m) => m.startsWith("mcp."))).toEqual([]);
  source.close();
});

test("failed directory sync can be retried on the same connection", async () => {
  const fake = fakeServer(connectedState(1));
  const source = createServerSource(fake.server);
  render(
    <SourceProvider source={source}>
      <McpPage />
    </SourceProvider>,
  );
  expect(screen.getByText(/Loading directory/)).toBeTruthy();
  await act(async () => {
    await Promise.resolve();
  });
  await act(async () =>
    fake.replyTo("directory.subscribe", { outcome: "failure", reason: "timeout" }),
  );
  expect(screen.getByText(/Directory sync failed/)).toBeTruthy();
  click("Retry");
  expect(fake.waiting()).toContain("directory.subscribe");
  await act(async () => fake.subscribed(1, { epoch: "e", seq: 1, entities: [], reset: true }));
  expect(screen.getByText(/Update the server on/)).toBeTruthy();
  source.close();
});

test("classification clears the editor and a pending Add survives closing the dialog", async () => {
  const { change } = await mount();
  const pending = deferred<Outcome<void>>();
  change.mockReturnValueOnce(pending.promise);
  click("Add server");
  type("Server name", "sample");
  type("Command", "fixture");
  click("Add variable");
  type("Variable 1 name", "SAMPLE");
  type("Variable 1 value", "plain");
  const toggle = screen.getByRole("switch", { name: "Variable 1 secret" });
  fireEvent.click(toggle);
  expect(screen.queryByLabelText("Variable 1 value")).toBeNull();
  fireEvent.click(toggle);
  expect(input("Variable 1 value").value).toBe("");
  click("Review definition");
  click("Confirm and save");
  click("Cancel");
  expect(button("Add server").disabled).toBe(true);
  expect(change).toHaveBeenCalledTimes(1);
  await act(async () => pending.resolve(ok(undefined)));
  expect(button("Add server").disabled).toBe(false);
});

test("a refused definition keeps the previous row and lets the person correct it", async () => {
  const { change } = await mount();
  click("Edit docs");
  type("Server name", "tasks");
  click("Review definition");
  click("Confirm and save");
  expect((await screen.findByRole("alert")).textContent).toMatch(/different server name/);
  click("Back to edit");
  type("Server name", "another");
  click("Review definition");
  change.mockResolvedValueOnce(failed("The MCP server exceeds 64 KiB."));
  click("Confirm and save");
  await screen.findByText(/exceeds 64 KiB/);
  click("Cancel");
  expect(button("Edit docs")).toBeTruthy();
});

test("the workspace selector keeps namesakes separate and Escape closes only the inner dialog", async () => {
  const workspace = createWorkspace({});
  const { user } = renderApp({ workspace });
  await user.click(button("Settings"));
  await user.click(await screen.findByRole("button", { name: "MCP Servers" }));
  const remote = workspace.source.forMachine!("000000000001");
  const local = workspace.source.forMachine!("local");
  const change = vi.spyOn(remote, "changeMcp");
  const here = vi.spyOn(local, "changeMcp");
  const picker = screen.getByRole("combobox", { name: "MCP connection" });
  await user.click(picker);
  expect(screen.queryByRole("option", { name: "All connections" })).toBeNull();
  await user.click(await screen.findByRole("option", { name: "build-linux" }));
  await user.click(button("Remove docs"));
  expect(screen.getByRole("dialog", { name: "Remove server" }).textContent).toContain(
    "build-linux",
  );
  await user.keyboard("{Escape}");
  await screen.findByRole("dialog", { name: "MCP Servers" });
  expect(change).not.toHaveBeenCalled();
  await user.click(button("Remove docs"));
  await user.click(button("Confirm removal"));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Remove docs" })).toBeNull());
  expect(change).toHaveBeenCalledTimes(1);
  expect(here).not.toHaveBeenCalled();
  expect(local.getState()?.mcp?.servers[0]?.name).toBe("docs");
});

test("a timed-out removal blocks writes until MCP sync or an unchanged directory reload", async () => {
  const { fake, source } = await liveSource({
    entities: [{ kind: "mcp", id: "machine", seq: 1, data: sampleDirectory() }],
  });
  const { change } = await mount(source);
  for (const how of ["live", "reload"]) {
    click("Remove docs");
    click("Confirm removal");
    await act(async () => fake.replyTo("mcp.remove", { outcome: "failure", reason: "timeout" }));
    await closed();
    expect(screen.getByText(uncertain)).toBeTruthy();
    expect(button("Remove docs").disabled).toBe(true);
    expect(button("Add server").disabled).toBe(true);
    fireEvent.click(button("Remove docs"));
    expect(screen.queryByRole("dialog")).toBeNull();
    if (how === "live") {
      act(() => fake.changed(1, "e1", 1, 2, []));
      expect(button("Remove docs").disabled).toBe(true);
      act(() =>
        fake.changed(1, "e1", 2, 3, [
          { kind: "mcp", id: "machine", seq: 3, data: sampleDirectory() },
        ]),
      );
    } else {
      click("Reload directory");
      expect(screen.queryByRole("button", { name: "Remove docs" })).toBeNull();
      await act(async () =>
        fake.subscribed(1, { reset: false, epoch: "e1", seq: 3, entities: [] }),
      );
    }
    expect(button("Remove docs").disabled).toBe(false);
    expect(screen.queryByText(uncertain)).toBeNull();
    expect(fake.waiting()).not.toContain("mcp.remove");
  }
  expect(change).toHaveBeenCalledTimes(2);
  source.close();
});

test("Retry connects an inactive SSH machine", async () => {
  const machines = fakeMachines([sshSummary(forgeId, "Forge", undefined, { active: false })]);
  const workspace = createWorkspace({ machines: machines.part });
  const { user } = renderApp({ workspace });
  await user.click(button("Settings"));
  await user.click(await screen.findByRole("button", { name: "MCP Servers" }));
  await user.click(await screen.findByRole("button", { name: "Retry" }));
  expect(machines.mocks.connect).toHaveBeenCalledExactlyOnceWith(forgeId);
});
test("Retry brings the disconnected sample machine online", async () => {
  const workspace = createWorkspace({});
  const { user } = renderApp({ workspace });
  await user.click(button("Settings"));
  await user.click(await screen.findByRole("button", { name: "MCP Servers" }));
  await user.click(screen.getByRole("combobox", { name: "MCP connection" }));
  await user.click(await screen.findByRole("option", { name: "vps-eu" }));
  await user.click(button("Retry"));
  expect(await screen.findByRole("button", { name: "Edit docs" })).toBeTruthy();
  expect(workspace.source.forMachine!("000000000002").getConnection()).toMatchObject({
    live: true,
  });
});
test.each(["Variable", "Header"])("duplicate %s pastes leave either field intact", async (kind) => {
  await mount();
  click("Add server");
  if (kind === "Header") click("HTTP");
  click("Add " + kind.toLowerCase());
  click("Add secret " + kind.toLowerCase());
  const first = kind + " 1 name",
    second = kind + " 2 name";
  type(first, "First");
  type(second, "Second");
  for (const [label, text] of [
    [first, kind === "Header" ? "sEcOnD" : "Second"],
    [second, "First"],
  ] as const) {
    const field = input(label);
    field.select();
    fireEvent.paste(field, { clipboardData: { getData: () => text } });
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(input(first).value).toBe("First");
    expect(input(second).value).toBe("Second");
  }
});
test("header and OAuth credentials named clientSecret have distinct controls and confirmations", async () => {
  const source = sample();
  await source.changeMcp!(
    { directory: source.getState()!.mcp!, connection: source.getConnection() },
    {
      method: "mcp.update",
      params: {
        id: "tasks",
        transport: {
          kind: "http",
          url: "https://localhost/tasks",
          headers: {},
          secretHeaders: ["clientSecret"],
          auth: "oauth",
          clientId: "manual",
        },
      },
    },
  );
  const { change } = await mount(source);
  for (const [label, kind] of [
    ["HTTP header", "header"],
    ["OAuth client secret", "oauth"],
  ] as const) {
    for (const operation of ["Set", "Clear"]) {
      click(operation + " " + label + " clientSecret for tasks");
      const dialog = screen.getByRole("dialog");
      expect(dialog.textContent).toContain(label + " clientSecret");
      if (operation === "Set") {
        type(label + " clientSecret", "test-" + kind);
        click("Save credential");
      } else click("Confirm clearing");
      await closed();
      expect(change.mock.calls.at(-1)?.[1]).toEqual({
        method: "mcp.setSecret",
        params: {
          kind,
          id: "tasks",
          name: "clientSecret",
          value: operation === "Set" ? "test-" + kind : null,
        },
      });
    }
  }
});
test("Enter on Review definition keeps keyboard focus inside the review", async () => {
  const user = userEvent.setup();
  await mount();
  await user.click(button("Edit docs"));
  type("Server name", "renamed");
  button("Review definition").focus();
  await user.keyboard("{Enter}");
  expect(document.activeElement).toBe(button("Back to edit"));
});
test("unsupported actions stay disabled on return until the connection changes", async () => {
  const { source, fake } = await liveSource({
    entities: [{ kind: "mcp", id: "machine", seq: 1, data: sampleDirectory() }],
  });
  const view = await mount(source);
  click("Remove docs");
  click("Confirm removal");
  await act(async () =>
    fake.replyTo("mcp.remove", { outcome: "error", code: "unknown_method", message: "unknown" }),
  );
  await closed();
  view.unmount();
  render(
    <SourceProvider source={source}>
      <McpPage />
    </SourceProvider>,
  );
  expect(button("Remove docs").disabled).toBe(true);
  expect(button("Edit docs").disabled).toBe(false);
  act(() => fake.setState(connectedState(2)));
  await act(async () => fake.subscribed(2, { reset: false, epoch: "e1", seq: 1, entities: [] }));
  expect(button("Remove docs").disabled).toBe(false);
  source.close();
});
test("credential paste reports trailing line breaks and clears the input before dispatch", async () => {
  const { change } = await mount();
  click("Set Environment variable KEY for docs");
  const field = input("Environment variable KEY");
  fireEvent.paste(field, { clipboardData: { getData: () => "test-paste\r\n" } });
  expect(screen.getByText(/line break at the end was left out/i)).toBeTruthy();
  expect(field.value === "test-paste").toBe(true);
  fireEvent.paste(field, { clipboardData: { getData: () => "interior\nbreak\r\n" } });
  expect(field.value === "test-paste").toBe(true);
  expect(field.getAttribute("aria-invalid")).toBe("true");
  field.select();
  fireEvent.paste(field, { clipboardData: { getData: () => "test-again\r\n" } });
  let cleared = false;
  change.mockImplementationOnce(async () => {
    cleared = field.value.length === 0;
    return ok(undefined);
  });
  click("Save credential");
  await closed();
  expect(cleared).toBe(true);
});
test("incapable agents cannot change offers and a full list permits only existing overrides", async () => {
  const data = sampleDirectory("p1");
  const { source, fake } = await liveSource({
    entities: [
      { kind: "mcp", id: "machine", seq: 1, data },
      { kind: "project", id: "p1", seq: 1, data: { name: "Project", path: "/fixture" } },
    ],
  });
  const agents = sample();
  source.listAgents = agents.listAgents;
  await mount(source);
  const group = within(screen.getByRole("group", { name: "docs" }));
  fireEvent.click(group.getByText(/Projects and agents/));
  await group.findAllByText(/Cannot use relayed servers/);
  const options = () => group.getAllByRole("button", { name: "Off" });
  const disabled = (element: HTMLElement) =>
    element.hasAttribute("disabled") || element.getAttribute("aria-disabled") === "true";
  expect(disabled(options()[2]!)).toBe(true);
  const switches = Array.from({ length: 1000 }, (_, i) => ({
    scope: "project" as const,
    id: "p" + i,
    server: "docs",
    on: true,
  }));
  for (const size of [999, 1000]) {
    act(() =>
      fake.changed(1, "e1", size - 998, size - 997, [
        {
          kind: "mcp",
          id: "machine",
          seq: size - 997,
          data: { ...data, switches: switches.slice(0, size) },
        },
      ]),
    );
    expect(disabled(options()[0]!)).toBe(false);
    expect(disabled(options()[1]!)).toBe(size === 1000);
  }
  source.close();
});
test("a late success after cancellation cannot report a saved change", async () => {
  const { change } = await mount();
  const pending = deferred<Outcome<void>>();
  change.mockReturnValueOnce(pending.promise);
  click("Remove docs");
  click("Confirm removal");
  click("Cancel");
  await act(async () => pending.resolve(ok(undefined)));
  expect(screen.queryByText(/Change saved/)).toBeNull();
  expect(button("Remove docs").disabled).toBe(false);
});
test("a late success from a replaced connection cannot report a saved change", async () => {
  const { change, source } = await mount();
  const pending = deferred<Outcome<void>>();
  change.mockReturnValueOnce(pending.promise);
  click("Remove docs");
  click("Confirm removal");
  vi.spyOn(source, "getConnection").mockReturnValue({ source: "sample" });
  await act(async () => pending.resolve(ok(undefined)));
  expect(screen.queryByText(/Change saved/)).toBeNull();
});
