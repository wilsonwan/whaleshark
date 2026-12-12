import { act, screen, waitFor, within } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { readDesktop, type Desktop } from "../desktop/desktop";
import type { InstallResult, ServerState } from "../desktop/server";
import { createServerSource, subscribeRetryMs } from "../sessions/server-source";
import { deferred } from "../test/agents";
import { fakeMachines, forgeId, localSummary, sshState, sshSummary } from "../test/machines";
import { renderApp } from "../test/app";
import { connectedState, fakeServer, liveSource, onLocal, sessionEntity } from "../test/server";

const offline: ServerState = { ...onLocal, state: "not-running", connectedBefore: false };
const app = { version: "2.0.1+app" };
const carriedServer = { version: "2.0.1+abc" };
const instance = { kind: "default" } as const;
const update = "Update the server to " + carriedServer.version;

function setup(state: ServerState, changes: Desktop = {}) {
  const fake = fakeServer(state);
  const result = deferred<InstallResult>();
  const install = vi.fn(() => result.promise);
  const desktop = { app, carriedServer, instance, server: { ...fake.server, install }, ...changes };
  const { user } = renderApp({ desktop, source: createServerSource(fake.server) });
  return { user, install, result, fake };
}

async function settings(user: ReturnType<typeof setup>["user"]) {
  await user.click(await screen.findByRole("button", { name: /^Connections:/ }));
  return within(await screen.findByRole("dialog", { name: "Connections" }));
}
test("install state and failure are shared between the notice and local settings", async () => {
  const { user, result, install } = setup(offline);
  expect(screen.queryByRole("note", { name: /Instance/ })).toBeNull();
  await user.click(await screen.findByRole("button", { name: "Install the server" }));
  expect(install).toHaveBeenCalledOnce();
  const dialog = await settings(user);
  expect(dialog.getByRole("button", { name: "Installing…" }).hasAttribute("disabled")).toBe(true);
  expect(dialog.getByText("App version")).toBeTruthy();
  expect(dialog.getByText(app.version)).toBeTruthy();
  expect(dialog.getByText("Server in this app")).toBeTruthy();
  expect(dialog.getByText(carriedServer.version)).toBeTruthy();
  await act(async () => result.resolve({ ok: false, message: "Failed to install" }));
  expect(dialog.getByRole("alert").textContent).toBe("Failed to install");
  await user.keyboard("{Escape}");
  expect(await screen.findByRole("alert")).toHaveProperty("textContent", "Failed to install");
  expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
});
test("another instance shows its badge but has no setup actions", async () => {
  setup(offline, { instance: { kind: "other", label: "dev-1" }, carriedServer: undefined });
  expect(screen.getByRole("note", { name: "Instance dev-1" }).textContent).toBe("dev-1");
  await screen.findByText("No Whaleshark server is running on this computer.");
  expect(screen.queryByText("Install the server")).toBeNull();
});
test.each(["2.0.1+old", "3.0.0", "unreadable"])("no update of %s", async (version) => {
  const { user } = setup(connectedState(1, version));
  expect((await settings(user)).queryByText(update)).toBeNull();
});
test("the older incompatible server gets an update in the local notice", async () => {
  setup({
    ...onLocal,
    state: "incompatible",
    server: { name: "a", version: "2.0.1-beta" },
    serverProtocol: 1,
    appProtocol: 2,
  });
  expect(await screen.findByRole("button", { name: update })).toBeTruthy();
});
test("a working session holds the update until it finishes", async () => {
  const { source, fake } = await liveSource({
    entities: [sessionEntity("s", 1, { state: "working" })],
  });
  const install = vi.fn(async () => ({ ok: true as const }));
  const { user } = renderApp({
    desktop: { instance, app, carriedServer, server: { ...fake.server, install } },
    source,
  });
  const dialog = await settings(user);
  const button = dialog.getByRole("button", { name: update });
  expect(button.hasAttribute("disabled")).toBe(true);
  expect(dialog.getByText("A session is working. Update when it finishes.")).toBeTruthy();
  act(() => fake.changed(1, "e1", 1, 2, [sessionEntity("s", 2, { state: "done" })]));
  expect(button.hasAttribute("disabled")).toBe(false);
  expect(install).not.toHaveBeenCalled();
  await user.click(button);
  expect(install).toHaveBeenCalledOnce();
});
test("the desktop reader requires a valid carried version and default instance before exposing install", async () => {
  const raw = {
    ...fakeServer().server,
    dropUpload: vi.fn(),
    install: vi.fn(async () => ({ ok: true })),
  };
  const desktop = { app, instance, carriedServer, server: raw };
  expect(await readDesktop(desktop).server?.install?.()).toEqual({ ok: true });
  expect(
    readDesktop({ ...desktop, instance: { kind: "other", label: "x" } }).server?.install,
  ).toBeUndefined();
  expect(
    readDesktop({ ...desktop, carriedServer: { version: "x" } }).server?.install,
  ).toBeUndefined();
});

test("the local update waits for the directory unless the server lacks it", async () => {
  const { user, fake } = setup(connectedState(1));
  const dialog = await settings(user);
  const button = dialog.getByRole("button", { name: update });
  expect(button.hasAttribute("disabled")).toBe(true);
  await act(async () =>
    fake.replyTo("directory.subscribe", {
      outcome: "error",
      code: "unknown_method",
      message: "No directory",
    }),
  );
  expect(button.hasAttribute("disabled")).toBe(false);
  await user.keyboard("{Escape}");
  expect(await screen.findByRole("button", { name: update })).toBeTruthy();
});

test("a remote directory cannot offer local installation or clear the local update guard", async () => {
  const remote = sshState(forgeId, offline);
  const machines = fakeMachines([localSummary(), sshSummary(forgeId, "Forge", remote)]);
  const { user } = setup(remote, { machines: machines.part });
  await screen.findByText("No Whaleshark server is running on Forge.");
  expect(screen.queryByText("Install the server")).toBeNull();
  const dialog = await settings(user);
  expect(dialog.getByRole("button", { name: update }).hasAttribute("disabled")).toBe(true);
  expect(
    within(dialog.getByRole("group", { name: "Forge" })).queryByText("App version"),
  ).toBeNull();
});

test("the browser has no instance, setup action or version details", async () => {
  const { user } = renderApp();
  expect(screen.queryByRole("note", { name: /Instance/ })).toBeNull();
  const dialog = await settings(user);
  for (const text of ["App version", "Server in this app", "Install the server"])
    expect(dialog.queryByText(text)).toBeNull();
});

test("a gap holds the update throughout a failed subscription and its retry", async () => {
  const { source, fake } = await liveSource({ entities: [sessionEntity("s", 1)] });
  const install = vi.fn(async () => ({ ok: true as const }));
  const { user } = renderApp({
    desktop: { instance, app, carriedServer, server: { ...fake.server, install } },
    source,
  });
  const button = (await settings(user)).getByRole("button", { name: update });
  expect(button.hasAttribute("disabled")).toBe(false);
  const working = sessionEntity("s", 3, { state: "working" });
  act(() => fake.changed(1, "e1", 2, 3, [working]));
  await user.click(button);
  expect(install).not.toHaveBeenCalled();
  vi.useFakeTimers();
  try {
    await act(async () =>
      fake.replyTo("directory.subscribe", { outcome: "failure", reason: "timeout" }),
    );
    expect(button.hasAttribute("disabled")).toBe(true);
    await act(async () => vi.advanceTimersByTimeAsync(subscribeRetryMs));
    expect(button.hasAttribute("disabled")).toBe(true);
    await act(async () =>
      fake.subscribed(1, { epoch: "e1", seq: 3, reset: true, entities: [working] }),
    );
    expect(screen.getByText("A session is working. Update when it finishes.")).toBeTruthy();
    expect(button.hasAttribute("disabled")).toBe(true);
    act(() => fake.changed(1, "e1", 3, 4, [sessionEntity("s", 4)]));
    expect(button.hasAttribute("disabled")).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

test("a live remote directory cannot clear the local update guard", async () => {
  const remote = sshState(forgeId, connectedState(2));
  const machines = fakeMachines([localSummary(), sshSummary(forgeId, "Forge", remote)]);
  machines.mocks.chosen.mockResolvedValue(forgeId);
  const { user, fake, install } = setup(remote, { machines: machines.part });
  await waitFor(() => expect(fake.waiting()).toContain("directory.subscribe"));
  await act(async () => fake.subscribed(2, { epoch: "remote", seq: 1, reset: true, entities: [] }));
  await screen.findByText("No sessions yet");
  const dialog = await settings(user);
  const button = dialog.getByRole("button", { name: update });
  expect(button.hasAttribute("disabled")).toBe(true);
  await user.click(button);
  expect(install).not.toHaveBeenCalled();
});

test("a failure follows connection changes until dismissed, with a local retry", async () => {
  const { user, fake, result } = setup(offline);
  await user.click(await screen.findByRole("button", { name: "Install the server" }));
  act(() =>
    fake.setState({
      ...onLocal,
      state: "unavailable",
      connectedBefore: false,
      message: "Cannot connect",
    }),
  );
  await act(async () => result.resolve({ ok: false, message: "Failed to install" }));
  expect(screen.getByRole("alert").textContent).toBe("Failed to install");
  expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  act(() => fake.setState({ ...onLocal, state: "connecting" }));
  expect(screen.getByRole("alert").textContent).toBe("Failed to install");
  act(() => fake.setState(connectedState(1)));
  await act(async () =>
    fake.subscribed(1, { epoch: "e", seq: 1, reset: true, entities: [sessionEntity("s", 1)] }),
  );
  expect(screen.getByRole("alert").textContent).toBe("Failed to install");
  await user.click(screen.getByRole("button", { name: "Try again" }));
  expect(fake.retry).toHaveBeenCalledOnce();
  await user.click(screen.getByRole("button", { name: "Dismiss" }));
  expect(screen.queryByRole("alert")).toBeNull();
  act(() => fake.setState(offline));
  expect(screen.queryByText("Failed to install")).toBeNull();
});

test("a skipped menu entry stays visible after reconnection until the next operation", async () => {
  const { user, fake, result, install } = setup(offline);
  await user.click(await screen.findByRole("button", { name: "Install the server" }));
  await act(async () => result.resolve({ ok: true, message: "Menu entry skipped" }));
  act(() => fake.setState(connectedState(1)));
  await act(async () => fake.subscribed(1, { epoch: "e", seq: 1, reset: true, entities: [] }));
  expect(screen.getByText("Menu entry skipped")).toBeTruthy();
  act(() => fake.setState(offline));
  install.mockReturnValueOnce(deferred<InstallResult>().promise);
  const dialog = await settings(user);
  await user.click(dialog.getByRole("button", { name: "Install the server" }));
  expect(screen.queryByText("Menu entry skipped")).toBeNull();
});

test("the setup message still retries this computer after choosing another machine", async () => {
  const remote = sshState(forgeId, offline);
  const machines = fakeMachines([localSummary(offline), sshSummary(forgeId, "Forge", remote)]);
  const { user, fake, result } = setup(offline, { machines: machines.part });
  await user.click(await screen.findByRole("button", { name: "Install the server" }));
  act(() => fake.setState(remote));
  await act(async () => result.resolve({ ok: false, message: "Failed to install" }));
  expect(screen.getByText("No Whaleshark server is running on Forge.")).toBeTruthy();
  expect(screen.getByRole("alert").textContent).toBe("Failed to install");
  await user.click(screen.getByRole("button", { name: "Try again on this computer" }));
  expect(machines.mocks.retry).toHaveBeenCalledExactlyOnceWith("local");
  expect(fake.retry).not.toHaveBeenCalled();
});
