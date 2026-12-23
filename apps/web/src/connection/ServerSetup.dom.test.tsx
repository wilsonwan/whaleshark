import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, test, vi } from "vite-plus/test";
import {
  readDesktop,
  type SetupReply,
  type SetupReport,
  type Progress,
  stepNames,
  type Desktop,
  type DesktopSetup,
} from "../desktop/desktop";
import type { InstallResult, ServerState } from "../desktop/server";
import { appVersionLabel } from "../help";
import { createServerSource, subscribeRetryMs } from "../sessions/server-source";
import { deferred } from "../test/agents";
import {
  fakeMachines,
  forgeId,
  localSummary,
  sshState,
  sshSummary,
  unfoldComputer,
} from "../test/machines";
import { renderApp } from "../test/app";
import { openConnections, renderNotice } from "../test/connection-notice";
import { connectedState, fakeServer, liveSource, onLocal, sessionEntity } from "../test/server";
import { restoreRealTimers } from "../test/timers";

const offline: ServerState = { ...onLocal, state: "not-running", connectedBefore: false };
const app = { version: "2.0.1+app" };
const carriedServer = { version: "2.0.1+abc" };
const instance = { kind: "default" } as const;
const update = "Update the server to " + carriedServer.version;

function setupApi() {
  const success = async () => ({ ok: true as const });
  return {
    jobs: async () => [],
    resume: vi.fn(success),
    probe: vi.fn(async () => ({ ok: true as const, report: { current: null } })),
    install: vi.fn(success),
    update: vi.fn(success),
    rollbackPreview: vi.fn(success),
    rollback: vi.fn(success),
    enableLinger: vi.fn(success),
    follow: vi.fn(success),
    cancelUpdate: vi.fn(success),
    cancelInstall: vi.fn(success),
    onProgress: () => () => {},
  } satisfies DesktopSetup;
}

async function confirmInstall(user: ReturnType<typeof setup>["user"]) {
  const confirm = within(
    await screen.findByRole("dialog", { name: "Install the server on this computer" }),
  );
  await user.click(confirm.getByRole("button", { name: "Install the server" }));
}
async function openUpdate(user: ReturnType<typeof setup>["user"], root: ReturnType<typeof within>) {
  await user.click(await root.findByRole("button", { name: update }));
  return screen.findByRole("button", { name: "Update now" });
}

function setup(
  state: ServerState,
  changes: Desktop = {},
  draw: typeof renderApp | typeof renderNotice = renderNotice,
) {
  const fake = fakeServer(state);
  const result = deferred<InstallResult>();
  const install = vi.fn(() => result.promise);
  const desktop = {
    app,
    carriedServer,
    instance,
    setup: setupApi(),
    server: { ...fake.server, install },
    ...changes,
  };
  const { user, unmount } = draw({ desktop, source: createServerSource(fake.server) });
  return { user, unmount, install, result, fake };
}

async function settings() {
  openConnections();
  return within(await screen.findByRole("dialog", { name: "Connections" }));
}
test("install state and failure are shared between the notice and local settings", async () => {
  const { user, result, install } = setup(offline);
  expect(screen.queryByRole("note", { name: /Instance/ })).toBeNull();
  await user.click(await screen.findByRole("button", { name: "Install the server" }));
  await confirmInstall(user);
  expect(install).toHaveBeenCalledOnce();
  const dialog = await settings();
  expect(dialog.getByText("Installing…")).toBeTruthy();
  expect(dialog.getByRole("button", { name: "Install the server" }).hasAttribute("disabled")).toBe(
    true,
  );
  unfoldComputer("This computer");
  expect(dialog.getByText("App version")).toBeTruthy();
  expect(dialog.getByText(appVersionLabel(app.version))).toBeTruthy();
  expect(dialog.getByText("Server in this app")).toBeTruthy();
  expect(dialog.getByText(carriedServer.version)).toBeTruthy();
  await act(async () => result.resolve({ ok: false, message: "Failed to install" }));
  expect(dialog.getByRole("alert").textContent).toBe("Failed to install");
  await user.keyboard("{Escape}");
  expect(await screen.findByRole("alert")).toHaveProperty("textContent", "Failed to install");
  expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
});
test("another instance shows its badge but has no setup actions", async () => {
  const other = { instance: { kind: "other", label: "dev-1" }, carriedServer: undefined } as const;
  const { unmount } = setup(offline, other, renderApp);
  expect(screen.getByRole("note", { name: "Instance dev-1" }).textContent).toBe("dev-1");
  unmount();
  setup(offline, other);
  await screen.findByText("No Whaleshark server is running on this computer.");
  expect(screen.queryByText("Install the server")).toBeNull();
});
test("an update is offered to an older incompatible server, not to another build of the same release", async () => {
  const { unmount } = setup(connectedState(1, "2.0.1+old"));
  expect((await settings()).queryByText(update)).toBeNull();
  unmount();
  setup({
    ...onLocal,
    state: "incompatible",
    server: { name: "a", version: "2.0.1-beta" },
    serverProtocol: 1,
    appProtocol: 2,
  });
  expect(await screen.findByRole("button", { name: update })).toBeTruthy();
});
test("the desktop bridge reader passes on only checked values", async () => {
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
  for (const value of [false, true, "false", null, 0, undefined])
    expect(readDesktop({ sshMultiplexing: value }).sshMultiplexing).toBe(
      typeof value === "boolean" ? value : undefined,
    );
  const report = { current: "2.0.1", previous: "1.0.0", version: "2.0.1" };
  const install = vi
    .fn<() => Promise<unknown>>()
    .mockResolvedValueOnce({ ok: true, report })
    .mockResolvedValueOnce({ ok: true, report: { current: "bad" } });
  const server = readDesktop({
    instance,
    app,
    carriedServer,
    server: { ...fakeServer().server, dropUpload: vi.fn(), install },
  }).server!;
  expect(await server.install!()).toEqual({ ok: true, report });
  expect(await server.install!()).not.toHaveProperty("report");
  const off = vi.fn();
  let send: (event: unknown) => void;
  const source = {
    ...setupApi(),
    onProgress(listener: typeof send) {
      send = listener;
      return off;
    },
    probe: vi.fn<() => Promise<unknown>>(),
  };
  expect(readDesktop({ setup: { ...source, rollback: null } }).setup).toBeUndefined();
  const api = readDesktop({ setup: source }).setup!;
  const listener = vi.fn();
  const stop = api.onProgress(listener);
  const event = { machine: forgeId, step: "update", waiting: true };
  for (const bad of [
    undefined,
    {},
    { ...event, machine: "bad" },
    { ...event, step: "constructor" },
    { ...event, waiting: 1 },
    { ...event, report: { current: "bad" } },
  ])
    send!(bad);
  send!(event);
  expect(listener).toHaveBeenCalledExactlyOnceWith(event);
  stop();
  expect(off).toHaveBeenCalledOnce();
  for (const reply of [
    null,
    {},
    { ok: true },
    { ok: false, message: "x".repeat(4001) },
    { ok: false, message: "\0" },
    ...[
      { current: "bad" },
      { ...available, size: 0 },
      { ...available, size: 160 * 1024 * 1024 + 1 },
      { ...available, system: { ...system, linger: "true" } },
      { ...available, system: { ...system, free: -1 } },
    ].map((report) => ({ ok: true, report })),
  ]) {
    source.probe.mockResolvedValueOnce(reply);
    expect((await api.probe(forgeId)).message).toContain("Could not read");
  }
  const full = {
    ok: true,
    message: "x".repeat(4000),
    report: { ...available, system, size: 160 * 1024 * 1024 },
  };
  source.probe.mockResolvedValueOnce(full);
  expect(await api.probe(forgeId)).toEqual(full);
  expect((await api.rollbackPreview(forgeId)).ok).toBe(false);
});

test("the local update waits for the directory even when the server lacks it", async () => {
  const { user, fake } = setup(connectedState(1));
  const dialog = await settings();
  const button = await openUpdate(user, dialog);
  const question = screen.getByRole("dialog", { name: /^Update the server on/ }).textContent;
  expect(question).toContain("Update when idle waits until no session has worked for 60 seconds.");
  expect(question).not.toMatch(/usually goes in|is replaced/);
  expect(button.hasAttribute("disabled")).toBe(true);
  await act(async () =>
    fake.replyTo("directory.subscribe", {
      outcome: "error",
      code: "unknown_method",
      message: "No directory",
    }),
  );
  expect(button.hasAttribute("disabled")).toBe(true);
  expect(screen.queryByText("Update anyway")).toBeNull();
  await user.keyboard("{Escape}");
  await user.keyboard("{Escape}");
  expect(await screen.findByRole("button", { name: update })).toBeTruthy();
});

test("a remote directory cannot offer local installation or clear the local update guard", async () => {
  const remote = sshState(forgeId, offline);
  const machines = fakeMachines([localSummary(), sshSummary(forgeId, "Forge", remote)]);
  const { user } = setup(remote, { machines: machines.part });
  await screen.findByText("No Whaleshark server is running on Forge.");
  expect(screen.queryByText("Install the server")).toBeNull();
  const dialog = await settings();
  expect((await openUpdate(user, dialog)).hasAttribute("disabled")).toBe(true);
  await user.keyboard("{Escape}");
  expect(
    within(dialog.getByRole("group", { name: "Forge" })).queryByText("App version"),
  ).toBeNull();
});

test("a gap holds the update throughout a failed subscription and its retry", async () => {
  const { source, fake } = await liveSource({ entities: [sessionEntity("s", 1)] });
  const install = vi.fn(async () => ({ ok: true as const }));
  const api = setupApi();
  const setActivity = (activity: "idle" | "busy") => [
    localSummary(connectedState(1), { activity }),
  ];
  const machines = fakeMachines(setActivity("idle"));
  const { user } = renderApp({
    desktop: {
      instance,
      app,
      carriedServer,
      machines: machines.part,
      setup: api,
      server: { ...fake.server, install },
    },
    source,
  });
  const button = await openUpdate(user, await settings());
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
    act(() => machines.set(setActivity("busy")));
    expect(
      screen.getByText("A session is working on this computer. Update when it finishes."),
    ).toBeTruthy();
    expect(button.hasAttribute("disabled")).toBe(true);
    act(() => machines.set(setActivity("idle")));
    act(() => fake.changed(1, "e1", 3, 4, [sessionEntity("s", 4)]));
    expect(button.hasAttribute("disabled")).toBe(false);
  } finally {
    restoreRealTimers();
  }
  await user.click(button);
  expect(api.update).toHaveBeenCalledExactlyOnceWith("local", "now");
  expect(install).not.toHaveBeenCalled();
});

test("a live remote directory cannot clear the local update guard", async () => {
  const remote = sshState(forgeId, connectedState(2));
  const machines = fakeMachines([localSummary(), sshSummary(forgeId, "Forge", remote)]);
  machines.mocks.chosen.mockResolvedValue(forgeId);
  const { user, fake, install } = setup(remote, { machines: machines.part });
  await waitFor(() => expect(fake.waiting()).toContain("directory.subscribe"));
  await act(async () => fake.subscribed(2, { epoch: "remote", seq: 1, reset: true, entities: [] }));
  expect(screen.queryByRole("region", { name: "Connection" })).toBeNull();
  const dialog = await settings();
  const button = await openUpdate(user, dialog);
  expect(button.hasAttribute("disabled")).toBe(true);
  await user.click(button);
  expect(install).not.toHaveBeenCalled();
});

test("a failure follows connection changes until dismissed, with a local retry", async () => {
  const { user, fake, result } = setup(offline);
  await user.click(await screen.findByRole("button", { name: "Install the server" }));
  await confirmInstall(user);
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
  await confirmInstall(user);
  await act(async () => result.resolve({ ok: true, message: "Menu entry skipped" }));
  act(() => fake.setState(connectedState(1)));
  await act(async () => fake.subscribed(1, { epoch: "e", seq: 1, reset: true, entities: [] }));
  expect(screen.getByText("Menu entry skipped")).toBeTruthy();
  act(() => fake.setState(offline));
  install.mockReturnValueOnce(deferred<InstallResult>().promise);
  const dialog = await settings();
  await user.click(dialog.getByRole("button", { name: "Install the server" }));
  await confirmInstall(user);
  expect(screen.queryByText("Menu entry skipped")).toBeNull();
});

test("the setup message still retries this computer after choosing another machine", async () => {
  const remote = sshState(forgeId, offline);
  const machines = fakeMachines([localSummary(offline), sshSummary(forgeId, "Forge", remote)]);
  const { user, fake, result } = setup(offline, { machines: machines.part });
  await user.click(await screen.findByRole("button", { name: "Install the server" }));
  await confirmInstall(user);
  act(() => fake.setState(remote));
  await act(async () => result.resolve({ ok: false, message: "Failed to install" }));
  expect(screen.getByText("No Whaleshark server is running on Forge.")).toBeTruthy();
  expect(screen.getByRole("alert").textContent).toBe("Failed to install");
  await user.click(screen.getByRole("button", { name: "Try again on this computer" }));
  expect(machines.mocks.retry).toHaveBeenCalledExactlyOnceWith("local");
  expect(fake.retry).not.toHaveBeenCalled();
});

const missing = { state: "not-installed", reason: "missing" };
const available = { current: null, version: carriedServer.version, size: 68_000_000 };
const system = {
  os: "Linux",
  arch: "x86_64",
  libc: "glibc 2.28",
  free: 1000000,
  systemd: true,
  tools: ["tar", "gzip", "sha256sum"],
  fetch: "curl",
  linger: "no",
} as const;
function remoteSetup(
  report: SetupReport = available,
  state: object = missing,
  extra: Partial<DesktopSetup> = {},
  sshMultiplexing?: boolean,
  draw?: typeof renderApp,
  change: Parameters<typeof sshSummary>[3] = {},
) {
  const remote = sshState(forgeId, state);
  const list = (activity: "idle" | "busy") => [
    localSummary(),
    sshSummary(forgeId, "Forge", remote, { activity, ...change }),
  ];
  const machines = fakeMachines(list("idle"));
  machines.mocks.chosen.mockResolvedValue(forgeId);
  let notify: (event: Progress) => void;
  const api = {
    ...setupApi(),
    probe: vi.fn<DesktopSetup["probe"]>(async (id) => ({
      ok: true,
      report: id === forgeId ? report : { current: null },
    })),
    onProgress: (listener: (event: Progress) => void) => {
      notify = listener;
      return () => {};
    },
    ...extra,
  };
  return {
    ...setup(remote, { setup: api, machines: machines.part, sshMultiplexing }, draw),
    api,
    machines,
    busy: () => act(() => machines.set(list("busy"))),
    progress: (step: Progress["step"], more: Partial<Progress> = {}) =>
      act(() => notify({ machine: forgeId, step, ...more })),
  };
}

const reconnectWarning =
  "Windows opens a new SSH connection for each step. Forge may ask you to sign in again.";
test("the setup check explains why a machine cannot be installed, and can check again", async () => {
  const states: [Partial<SetupReport>, string, boolean][] = [
    [{ unsupported: "Forge runs on sparc." }, "Not supported. Forge runs on sparc.", false],
    [{ current: "3.0.0" }, "The server on Forge is newer than this app. Update this app.", false],
    [{ missing: "Forge needs tar." }, "Missing tools. Forge needs tar.", true],
  ];
  for (const [fields, text, disabled] of states) {
    const { api, user, unmount } = remoteSetup({ ...available, ...fields });
    await screen.findByText(text);
    const button = screen.queryByRole("button", { name: "Install the server" });
    if (disabled) expect(button?.hasAttribute("disabled")).toBe(true);
    else expect(button).toBeNull();
    expect(screen.queryByRole("button", { name: update })).toBeNull();
    expect(api.probe).toHaveBeenCalledExactlyOnceWith(forgeId, "background");
    await user.click(screen.getByRole("button", { name: "Check again" }));
    expect(api.probe).toHaveBeenLastCalledWith(forgeId);
    unmount();
  }
});
test("a computer from before installs at its button, with the folders under closed details", async () => {
  const result = deferred<SetupReply>();
  const install = vi.fn(() => result.promise);
  const { user, progress } = remoteSetup(available, missing, { install });
  const details = (await screen.findByText(/68 MB/)).closest("details")!;
  expect(details.open).toBe(false);
  expect(details.textContent).toContain("~/.local/share/whaleshark/server");
  expect(details.textContent).toContain("~/.whaleshark");
  expect(details.textContent).toContain("It starts with the computer.");
  expect(install).not.toHaveBeenCalled();
  screen.getByRole("button", { name: "Install the server" }).focus();
  await user.keyboard("{Enter}");
  expect(install).toHaveBeenCalledExactlyOnceWith(forgeId);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByText("Installing on Forge…")).toBeTruthy();
  for (const [step, text] of [
    ["space", stepNames.space],
    ["download", stepNames.download],
    ["verify", stepNames.verify],
    ["unpack", stepNames.unpack],
    ["install", "Setting up the server"],
    ["cleanup", stepNames.cleanup],
  ] as const) {
    progress(step, { installing: true });
    expect(screen.getByRole("status").textContent).toBe(text + "…");
  }
  const page = await settings();
  expect(page.getByText("Cleaning up…")).toBeTruthy();
  await act(async () => result.resolve({ ok: false, message: "<img src=x> & failed" }));
  expect(page.getByRole("alert").textContent).toBe("<img src=x> & failed");
  expect(page.getByRole("alert").querySelector("img")).toBeNull();
  await user.keyboard("{Escape}");
  expect(screen.getByRole("alert").textContent).toBe("<img src=x> & failed");
});

test("a server that is set up another way is replaced only at the button", async () => {
  const report = { ...available, system: { ...system, tools: [...system.tools], service: true } };
  const { user, api } = remoteSetup(report);
  await screen.findByText("Another Whaleshark server is set up on Forge. Installing replaces it.");
  expect(api.install).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Install the server" }));
  expect(api.install).toHaveBeenCalledExactlyOnceWith(forgeId, "replace");
});

describe("a connection that was just added", () => {
  test("shows its step at the button of the sidebar until it is connected", async () => {
    const { progress, reply, turn, fake } = added(missing, {}, { draw: renderApp });
    const button = await screen.findByRole("button", {
      name: /^Connections: Installing on Forge…/,
    });
    progress("unpack", { installing: true });
    expect(button.getAttribute("aria-label")).toBe(
      "Connections: Installing on Forge… " + stepNames.unpack + "…",
    );
    await turn(connectedState(2));
    await act(async () => fake.subscribed(2, { epoch: "e", seq: 1, reset: true, entities: [] }));
    await reply({ ok: true, report: { ...available, current: carriedServer.version } });
    expect(button.getAttribute("aria-label")).toBe("Connections: Connected");
  });

  const connecting = { state: "connecting" };
  const needsPerson = { state: "needs-person", reason: "auth", message: "Sign in." };
  function added(
    state: object = missing,
    extra: Partial<DesktopSetup> = {},
    options: { sshMultiplexing?: boolean; draw?: typeof renderApp } = {},
  ) {
    const result = deferred<SetupReply>();
    const install = vi.fn<DesktopSetup["install"]>(() => result.promise);
    const page = remoteSetup(
      available,
      state,
      { install, ...extra },
      options.sshMultiplexing,
      options.draw,
      { adding: true },
    );
    const turn = (next: object, change: Parameters<typeof sshSummary>[3] = {}) =>
      act(async () => {
        const state = sshState(forgeId, next);
        page.machines.set([localSummary(), sshSummary(forgeId, "Forge", state, change)]);
        page.fake.setState(state);
      });
    return { ...page, install, turn, reply: (r: SetupReply) => act(async () => result.resolve(r)) };
  }
  const row = async () => within((await settings()).getByRole("group", { name: "Forge" }));

  test("gets the server by itself, says where it is, and leaves nothing to dismiss", async () => {
    const { install, progress, reply, turn, api, fake } = added();
    await screen.findByText("Installing on Forge…");
    expect(install).toHaveBeenCalledExactlyOnceWith(forgeId);
    expect(api.probe).not.toHaveBeenCalledWith(forgeId, "background");
    progress("download", { installing: true, cancellable: true, report: available });
    expect(screen.getByRole("status").textContent).toBe("Downloading…");
    expect(screen.getByText(/68 MB/).closest("details")!.open).toBe(false);
    const line = await row();
    expect(line.getByText("Installing on Forge…")).toBeTruthy();
    expect(line.getByText("Installing the server")).toBeTruthy();
    expect(line.queryByText(/Windows opens a new SSH connection/)).toBeNull();
    expect(line.queryByRole("button", { name: "Try again" })).toBeNull();
    progress("install", { installing: true, cancellable: false });
    expect(line.queryByRole("button", { name: "Cancel" })).toBeNull();
    await turn(connectedState(2));
    await act(async () => fake.subscribed(2, { epoch: "e", seq: 1, reset: true, entities: [] }));
    await reply({ ok: true, report: { ...available, current: carriedServer.version } });
    expect(line.getByText("Connected")).toBeTruthy();
    expect(line.queryByRole("status")).toBeNull();
    expect(line.queryByRole("button", { name: "Dismiss" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Connection", hidden: true })).toBeNull();
    expect(install).toHaveBeenCalledOnce();
  });

  test("waits for the sign-in, however late it works", async () => {
    const { install, turn } = added(connecting);
    await turn(needsPerson, { adding: true });
    expect(install).not.toHaveBeenCalled();
    await turn(missing, { adding: true });
    expect(install).toHaveBeenCalledExactlyOnceWith(forgeId);
  });

  test.each([
    ["does not run", { state: "not-running", connectedBefore: false }],
    ["is older", { state: "not-installed", reason: "old" }],
    [
      "speaks another protocol",
      {
        state: "incompatible",
        server: { name: "s", version: "1.0.0" },
        serverProtocol: 1,
        appProtocol: 2,
      },
    ],
    ["runs", connectedState(2)],
  ])("keeps a server that %s", async (_name, state) => {
    const { install, turn } = added(connecting);
    await turn(state);
    await row();
    expect(install).not.toHaveBeenCalled();
  });

  test.each([
    [{ unsupported: "Forge runs on sparc." }, "Not supported. Forge runs on sparc."],
    [{ missing: "Forge needs tar." }, "Missing tools. Forge needs tar."],
  ])("says why nothing can be installed: %o", async (fields, text) => {
    const { reply, turn, install } = added();
    await screen.findByText("Installing on Forge…");
    await turn(missing);
    await reply({ ok: true, report: { ...available, ...fields } });
    expect(screen.getByText(text)).toBeTruthy();
    expect(screen.queryByText("Installing on Forge…")).toBeNull();
    expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
    expect(install).toHaveBeenCalledOnce();
  });

  test("can be cancelled, and then waits for the button", async () => {
    const { user, api, progress, reply, turn, install } = added();
    await screen.findByText("Installing on Forge…");
    progress("download", { installing: true, cancellable: true });
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(api.cancelInstall).toHaveBeenCalledExactlyOnceWith(forgeId);
    await turn(missing);
    await reply({ ok: true, report: available });
    expect(screen.queryByText("Installing on Forge…")).toBeNull();
    expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
    expect(screen.getByRole("button", { name: "Install the server" })).toBeTruthy();
    expect(install).toHaveBeenCalledOnce();
  });

  test("keeps a failure until it is dismissed or tried again, and never repeats by itself", async () => {
    const { user, reply, turn, install } = added();
    await screen.findByText("Installing on Forge…");
    await turn(missing);
    await reply({ ok: false, message: "Could not download.", report: available });
    expect(screen.getByRole("alert").textContent).toBe("Could not download.");
    await turn({ state: "unavailable", message: "Gone", connectedBefore: false });
    await turn(missing);
    expect(screen.getByRole("alert").textContent).toBe("Could not download.");
    expect(install).toHaveBeenCalledOnce();
    expect(screen.queryByRole("button", { name: "Install the server" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(install).toHaveBeenCalledTimes(2);
  });

  test("a dismissed failure leaves the button", async () => {
    const { user, reply, turn, install } = added();
    await screen.findByText("Installing on Forge…");
    await turn(missing);
    await reply({ ok: false, message: "Could not download.", report: available });
    await user.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: "Install the server" })).toBeTruthy();
    expect(install).toHaveBeenCalledOnce();
  });

  test("a fresh page joins the install that runs, and starts none beside it", async () => {
    const result = deferred<SetupReply>();
    const resume = vi.fn(() => result.promise);
    const jobs = async () => [
      { machine: forgeId, step: "download" as const, installing: true as const, cancellable: true },
    ];
    const { install } = added(missing, { jobs, resume });
    await screen.findByText("Downloading…");
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
    expect(resume).toHaveBeenCalledExactlyOnceWith(forgeId);
    expect(install).not.toHaveBeenCalled();
  });

  test("the row alone says that Windows may ask to sign in again", async () => {
    added(missing, {}, { sshMultiplexing: false });
    await screen.findByText("Installing on Forge…");
    expect(screen.queryByText(reconnectWarning)).toBeNull();
    expect((await row()).getByText(reconnectWarning)).toBeTruthy();
  });
});

test.each(["update", "rollback", "enableLinger"] as const)(
  "a %s that works leaves nothing to dismiss",
  async (action) => {
    const report = { ...older, system: { ...system, tools: [...system.tools] } };
    const { user, fake, api } = remoteSetup(report, connectedState(2, "1.0.0"), {
      rollbackPreview: async () => ({
        ok: true,
        preview: { from: "1.0.0", to: "0.9.0", restoresBackupFrom: null },
      }),
    });
    await waitFor(() => expect(fake.waiting()).toContain("directory.subscribe"));
    await act(async () => fake.subscribed(2, { epoch: "e", seq: 1, reset: true, entities: [] }));
    await settings();
    const row = unfoldComputer("Forge");
    const [opens, confirms] = {
      update: [update, "Update now"],
      rollback: ["Roll back to 0.9.0…", "Roll back"],
      enableLinger: ["Keep it running", "Keep it running"],
    }[action];
    await user.click(await row.findByRole("button", { name: opens }));
    const question = within(await screen.findByRole("dialog", { name: /on Forge$/ }));
    await user.click(question.getByRole("button", { name: confirms }));
    expect(api[action]).toHaveBeenCalledOnce();
    await waitFor(() => expect(screen.queryByRole("dialog", { name: /on Forge$/ })).toBeNull());
    expect(row.queryByRole("status")).toBeNull();
    expect(row.queryByRole("button", { name: "Dismiss" })).toBeNull();
  },
);

test("an install on this computer that works leaves nothing to dismiss", async () => {
  const { user, fake, result } = setup(offline);
  await user.click(await screen.findByRole("button", { name: "Install the server" }));
  await confirmInstall(user);
  await act(async () => result.resolve({ ok: true }));
  act(() => fake.setState(connectedState(1)));
  await act(async () => fake.subscribed(1, { epoch: "e", seq: 1, reset: true, entities: [] }));
  expect(screen.queryByRole("region", { name: "Connection" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
});

const incompatible = {
  state: "incompatible",
  server: { name: "server", version: "1.0.0" },
  serverProtocol: 1,
  appProtocol: 2,
};
const older = { ...available, current: "1.0.0", previous: "0.9.0" };
test("only separate confirmation can update an incompatible server", async () => {
  const { user, api } = remoteSetup(older, incompatible);
  await screen.findByText("Update available");
  expect(screen.queryByText(/Roll back to/)).toBeNull();
  const warn = async () => {
    const now = await openUpdate(user, within(document.body));
    expect(screen.queryByText("Update when idle")).toBeNull();
    expect(screen.getByText("Updating restarts the server.")).toBeTruthy();
    await user.click(now);
    const dialog = within(await screen.findByRole("dialog", { name: "Update anyway on Forge?" }));
    expect(dialog.getByText(/cut short and recorded as interrupted/)).toBeTruthy();
    expect(document.activeElement === dialog.getByRole("button", { name: "Cancel" })).toBe(true);
    return dialog;
  };
  await warn();
  await user.keyboard("{Enter}");
  expect(api.update).not.toHaveBeenCalled();
  const confirm = await warn();
  await user.click(confirm.getByRole("button", { name: "Update anyway" }));
  expect(api.update).toHaveBeenCalledExactlyOnceWith(forgeId, "now", true);
});
test("an unreachable or newer server is offered no forced update", async () => {
  for (const state of [
    { state: "unavailable", message: "Offline", connectedBefore: false },
    { ...incompatible, serverProtocol: 3 },
  ]) {
    const { user, unmount } = remoteSetup(older, state);
    const row = within((await settings()).getByRole("group", { name: "Forge" }));
    await row.findByText("Installed server 1.0.0");
    if ("serverProtocol" in state) {
      expect(row.queryByText(update)).toBeNull();
      expect(row.getByText(/newer than this app/)).toBeTruthy();
    } else {
      expect((await openUpdate(user, row)).hasAttribute("disabled")).toBe(true);
      expect(screen.getByText(/cannot tell whether Forge is idle/)).toBeTruthy();
      await user.keyboard("{Escape}");
    }
    expect(screen.queryByText("Update anyway")).toBeNull();
    unmount();
  }
});
test("the wait stays on the named row, which can cancel it", async () => {
  const result = deferred<SetupReply>();
  const updateServer = vi.fn(() => result.promise);
  const { user, api, progress } = remoteSetup(
    older,
    missing,
    { update: updateServer },
    undefined,
    renderApp,
  );
  const page = await settings();
  const row = within(page.getByRole("group", { name: "Forge" }));
  await row.findByText("Update available");
  const now = await openUpdate(user, row);
  expect(now.hasAttribute("disabled")).toBe(true);
  await user.click(screen.getByRole("button", { name: "Update when idle" }));
  expect(updateServer).toHaveBeenCalledExactlyOnceWith(forgeId, "idle");
  progress("update", { waiting: true });
  expect(page.getByText("Update waiting for idle")).toBeTruthy();
  expect(page.getByRole("button", { name: "Update now" }).hasAttribute("disabled")).toBe(true);
  await user.click(page.getByRole("button", { name: "Cancel" }));
  expect(api.cancelUpdate).toHaveBeenCalledExactlyOnceWith(forgeId);
  await act(async () => result.resolve({ ok: true, message: "Update cancelled." }));
  expect(screen.queryByText("Update waiting for idle")).toBeNull();
});
test("a rollback shows its preview first and waits for an idle machine to restore a backup", async () => {
  const reason = "No matching backup is kept, so the older server cannot open the database.";
  for (const time of ["20260301T000000Z", null, "failed"]) {
    const rollbackPreview = vi.fn<DesktopSetup["rollbackPreview"]>(async () =>
      time === "failed"
        ? { ok: false, message: reason }
        : { ok: true, preview: { from: "1.0.0", to: "0.8.0", restoresBackupFrom: time } },
    );
    const { user, api, busy, fake, unmount } = remoteSetup(older, connectedState(2, "1.0.0"), {
      rollbackPreview,
    });
    await waitFor(() => expect(fake.waiting()).toContain("directory.subscribe"));
    await act(async () => fake.subscribed(2, { epoch: "e", seq: 1, reset: true, entities: [] }));
    await settings();
    const row = unfoldComputer("Forge");
    await user.click(await row.findByRole("button", { name: "Roll back to 0.9.0…" }));
    const dialog = within(
      await screen.findByRole("dialog", { name: "Roll back the server on Forge" }),
    );
    expect(rollbackPreview).toHaveBeenCalledExactlyOnceWith(forgeId);
    if (time === "failed") {
      expect(dialog.getByRole("alert").textContent).toBe(reason);
      expect(dialog.queryByText("Roll back")).toBeNull();
    } else {
      expect(dialog.getByText(/Roll back Forge from 1.0.0 to 0.8.0/)).toBeTruthy();
      expect(!!dialog.queryByText(/Changes since then/)).toBe(!!time);
      const confirm = dialog.getByRole("button", { name: "Roll back" });
      if (time) {
        busy();
        expect(confirm.hasAttribute("disabled")).toBe(true);
        await user.click(confirm);
        expect(api.rollback).not.toHaveBeenCalled();
      } else {
        await user.click(confirm);
        expect(api.rollback).toHaveBeenCalledExactlyOnceWith(forgeId);
      }
    }
    unmount();
  }
});
test("only a confirmed request sets the server to keep running", async () => {
  const { user, api } = remoteSetup({ ...older, system: { ...system, tools: [...system.tools] } });
  await screen.findByText(/server stops when you log out of Forge/);
  await user.click(screen.getByRole("button", { name: "Keep it running" }));
  expect(api.enableLinger).not.toHaveBeenCalled();
  const dialog = within(
    await screen.findByRole("dialog", { name: "Keep the server running on Forge" }),
  );
  await user.click(dialog.getByRole("button", { name: "Keep it running" }));
  expect(api.enableLinger).toHaveBeenCalledExactlyOnceWith(forgeId);
});
test("an unknown install is rechecked on each new connection until the probe succeeds", async () => {
  let count = 0;
  const probe = vi.fn<DesktopSetup["probe"]>(async (id) => {
    if (id !== forgeId) return { ok: true, report: { current: null } };
    count++;
    if (count === 2) return { ok: false, message: "Link lost" };
    return { ok: true, report: count === 1 ? older : { ...older, current: "2.0.1" } };
  });
  const updateServer = vi.fn<DesktopSetup["update"]>(async () => ({
    ok: false,
    message: "The result is unknown.",
  }));
  const { user, machines, fake } = remoteSetup(older, connectedState(2, "1.0.0"), {
    probe,
    update: updateServer,
  });
  await waitFor(() => expect(fake.waiting()).toContain("directory.subscribe"));
  await act(async () => fake.subscribed(2, { epoch: "e", seq: 1, reset: true, entities: [] }));
  const row = within((await settings()).getByRole("group", { name: "Forge" }));
  const now = await openUpdate(user, row);
  await user.click(now);
  await row.findByText("The result is unknown.");
  await user.click(row.getByRole("button", { name: "Dismiss" }));
  for (const connection of [3, 4]) {
    const next = sshState(forgeId, connectedState(connection, "2.0.1"));
    await act(async () => {
      machines.set([localSummary(), sshSummary(forgeId, "Forge", next, { activity: "idle" })]);
      fake.setState(next);
    });
    expect(probe.mock.calls.filter(([id]) => id === forgeId)).toHaveLength(connection - 1);
  }
  unfoldComputer("Forge");
  expect(row.getByText("Installed server 2.0.1")).toBeTruthy();
  expect(updateServer).toHaveBeenCalledOnce();
});
test("a server that appears by itself is read again, and never shows as connected and not installed", async () => {
  let installed = false;
  const probe = vi.fn<DesktopSetup["probe"]>(async (id) => ({
    ok: true,
    report: id === forgeId ? { ...older, current: installed ? "1.0.0" : null } : { current: null },
  }));
  const missing = { state: "not-installed", reason: "missing", socket: "", machine: "" } as const;
  const { machines, fake } = remoteSetup(older, missing as ServerState, { probe });
  const row = within((await settings()).getByRole("group", { name: "Forge" }));
  expect(await row.findByText("Not installed")).toBeTruthy();
  installed = true;
  const next = sshState(forgeId, connectedState(3, "1.0.0"));
  await act(async () => {
    machines.set([localSummary(), sshSummary(forgeId, "Forge", next, { activity: "idle" })]);
    fake.setState(next);
  });
  unfoldComputer("Forge");
  expect(await row.findByText("Installed server 1.0.0")).toBeTruthy();
  expect(row.queryByText("Not installed")).toBeNull();
});
test("a fresh page finds a waiting update and can cancel it", async () => {
  const result = deferred<SetupReply>();
  const jobs = vi.fn(async () => [{ machine: forgeId, step: "update" as const, waiting: true }]);
  const resume = vi.fn(() => result.promise);
  const { api, user } = remoteSetup(older, missing, { jobs, resume });
  await screen.findByText("Update waiting for idle");
  expect(resume).toHaveBeenCalledExactlyOnceWith(forgeId);
  expect(api.probe).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(api.cancelUpdate).toHaveBeenCalledExactlyOnceWith(forgeId);
  await act(async () => result.resolve({ ok: true, report: older }));
  expect(screen.queryByText("Update waiting for idle")).toBeNull();
  expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
});
test("a revised rollback shows the new restore and waits for another confirmation", async () => {
  const rollbackPreview = vi.fn<DesktopSetup["rollbackPreview"]>(async () => ({
    ok: true,
    preview: { from: "1.0.0", to: "0.9.0", restoresBackupFrom: null },
  }));
  const rollback = vi
    .fn<DesktopSetup["rollback"]>()
    .mockResolvedValueOnce({
      ok: true,
      preview: { from: "2.0.0", to: "1.0.0", restoresBackupFrom: "20260301T000000Z" },
      message: "Review the new plan.",
    })
    .mockResolvedValueOnce({ ok: true, report: older });
  const { user, fake } = remoteSetup(older, connectedState(2, "1.0.0"), {
    rollbackPreview,
    rollback,
  });
  await waitFor(() => expect(fake.waiting()).toContain("directory.subscribe"));
  await act(async () => fake.subscribed(2, { epoch: "e", seq: 1, reset: true, entities: [] }));
  await settings();
  const row = unfoldComputer("Forge");
  await user.click(await row.findByRole("button", { name: "Roll back to 0.9.0…" }));
  const dialog = within(
    await screen.findByRole("dialog", { name: "Roll back the server on Forge" }),
  );
  await user.click(dialog.getByRole("button", { name: "Roll back" }));
  expect(dialog.getByText(/Roll back Forge from 2.0.0 to 1.0.0/)).toBeTruthy();
  expect(dialog.getByText(/Changes since then/)).toBeTruthy();
  expect(dialog.getByText("Review the new plan.")).toBeTruthy();
  expect(rollback).toHaveBeenCalledOnce();
  await user.click(dialog.getByRole("button", { name: "Roll back" }));
  expect(rollback).toHaveBeenCalledTimes(2);
  expect(row.queryByRole("button", { name: "Dismiss" })).toBeNull();
});

const connectedHere = connectedState(1, "1.0.0");
const onlyHere = () => fakeMachines([localSummary(connectedHere)]).part;
test("the server of this computer follows the app without a word, and says when it waits", async () => {
  const result = deferred<SetupReply>();
  const follow = vi.fn<DesktopSetup["follow"]>(() => result.promise);
  let tell: (progress: Progress) => void = () => {};
  const { user } = setup(
    connectedHere as ServerState,
    {
      machines: onlyHere(),
      setup: {
        ...setupApi(),
        follow,
        onProgress: (listener) => {
          tell = listener;
          return () => {};
        },
      },
    },
    renderApp,
  );
  await waitFor(() => expect(follow).toHaveBeenCalledExactlyOnceWith("local", undefined));
  expect(screen.queryByText(/Server setup on/)).toBeNull();
  act(() => tell({ machine: "local", step: "update", waiting: true, automatic: true }));
  const page = await settings();
  expect(page.getByText("Updates by itself when nothing is running there")).toBeTruthy();
  expect(page.queryByRole("button", { name: "Cancel" })).toBeNull();
  await act(async () =>
    result.resolve({ ok: true, message: "Installed.", report: { ...older, current: "2.0.1+abc" } }),
  );
  expect(page.queryByText("Installed.")).toBeNull();
  expect(page.queryByRole("button", { name: "Dismiss" })).toBeNull();
  await user.keyboard("{Escape}");
});
test("an update that failed by itself is told once with Try again", async () => {
  const failure = {
    ok: false,
    message: "It was not updated.",
    details: "No space.",
    again: true,
  } as const;
  const follow = vi.fn<DesktopSetup["follow"]>(async (_id, again) =>
    again ? { ok: true } : failure,
  );
  const { user } = setup(
    connectedHere as ServerState,
    { machines: onlyHere(), setup: { ...setupApi(), follow } },
    renderNotice,
  );
  expect((await screen.findByRole("alert")).textContent).toBe("It was not updated.");
  expect(screen.getByText("No space.").closest("details")!.open).toBe(false);
  expect(screen.queryByRole("button", { name: /^Update the server/ })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Try again" }));
  expect(follow).toHaveBeenLastCalledWith("local", "again");
  await waitFor(() => expect(screen.queryByText("It was not updated.")).toBeNull());
});
