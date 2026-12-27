import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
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
import { createServerSource } from "../sessions/server-source";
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
import { installPauses } from "./install-tries";
import { offer, upToDate } from "./ServerSetup";
import { openConnections, renderNotice } from "../test/connection-notice";
import { connectedState, fakeServer, onLocal, sessionEntity } from "../test/server";
import { restoreRealTimers } from "../test/timers";

const offline: ServerState = { ...onLocal, state: "not-running", connectedBefore: false };
const app = { version: "2.0.1+app" };
const carriedServer = { version: "2.0.1+abc" };
const instance = { kind: "default" } as const;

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
    hurryUpdate: vi.fn(success),
    updateStops: vi.fn(async () => false),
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
  return within(await screen.findByRole("group", { name: "Connections" }));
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
  await screen.findByText("The server on this computer is not running.");
  expect(screen.queryByText("Install the server")).toBeNull();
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
  const event = { machine: forgeId, step: "update", cancellable: true };
  for (const bad of [
    undefined,
    {},
    { ...event, machine: "bad" },
    { ...event, step: "constructor" },
    { ...event, cancellable: 1 },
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

test("another computer cannot offer the installation of this one", async () => {
  const remote = sshState(forgeId, offline);
  const machines = fakeMachines([localSummary(), sshSummary(forgeId, "Forge", remote)]);
  setup(remote, { machines: machines.part });
  await screen.findByText("The server on Forge is not running.");
  expect(screen.queryByText("Install the server")).toBeNull();
  const dialog = await settings();
  expect(
    within(dialog.getByRole("group", { name: "Forge" })).queryByText("App version"),
  ).toBeNull();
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

test.each(["before", "after"])(
  "Getting started shows a startup warning received %s connection",
  async (when) => {
    localStorage.clear();
    const fresh: typeof renderApp = (options) => renderApp({ ...options, fresh: true });
    const { user, fake, result } = setup(offline, {}, fresh);
    const step = within(await screen.findByRole("region", { name: "This computer" }));
    await user.click(await step.findByRole("button", { name: "Install the server" }));
    expect(screen.getByText(/It usually starts with the computer/)).toBeTruthy();
    await confirmInstall(user);
    const message =
      "The server starts at your first login and stops at your last logout. " +
      "Ask an administrator to run sudo loginctl enable-linger tester";
    const finish = () => act(async () => result.resolve({ ok: true, message }));
    if (when === "before") await finish();
    act(() => fake.setState(connectedState(1)));
    await act(async () => fake.subscribed(1, { epoch: "e", seq: 1, reset: true, entities: [] }));
    expect(step.getByText("Whaleshark is running on this computer")).toBeTruthy();
    if (when === "after") await finish();
    expect(step.getByText(message).getAttribute("role")).toBe("status");
  },
);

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
  expect(screen.getByText("The server on Forge is not running.")).toBeTruthy();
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
    expect(api.probe).toHaveBeenCalledExactlyOnceWith(forgeId, "background");
    await user.click(screen.getByRole("button", { name: "Check again" }));
    expect(api.probe).toHaveBeenLastCalledWith(forgeId);
    unmount();
  }
});
test("a server too old to talk to is not called newer as well", async () => {
  remoteSetup({ ...available, current: "3.0.0" }, { state: "not-installed", reason: "old" });
  await screen.findByText("This app has no newer server for Forge. Update this app.");
  expect(screen.queryByText(/is newer than this app/)).toBeNull();
});
test("an older server that runs until a restart is called neither newer nor up to date", () => {
  const messageOf = (running: string, current: string) =>
    offer({ ...available, current }, sshState(forgeId, connectedState(2, running)), "Forge")
      .message;
  expect(messageOf("1.0.0", "3.0.0")).toBeUndefined();
  expect(messageOf("1.0.0", carriedServer.version)).toBeUndefined();
  expect(messageOf(carriedServer.version, carriedServer.version)).toBe(upToDate);
});
test("a computer from before installs at its button, with the folders under closed details", async () => {
  const result = deferred<SetupReply>();
  const install = vi.fn(() => result.promise);
  const { user, progress } = remoteSetup(available, missing, { install });
  const details = (await screen.findByText(/68 MB/)).closest("details")!;
  expect(details.open).toBe(false);
  expect(details.textContent).toContain("~/.local/share/whaleshark/server");
  expect(details.textContent).toContain("~/.whaleshark");
  expect(details.textContent).toContain("It usually starts with the computer.");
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

test("only a successful background check finding no service clears replacement confirmation", async () => {
  for (const service of ["unknown", "absent"]) {
    const report = { ...available, system: { ...system, tools: [...system.tools], service: true } };
    const install = vi
      .fn<DesktopSetup["install"]>()
      .mockResolvedValueOnce({ ok: false, message: "Download failed", report })
      .mockResolvedValue({ ok: true });
    const probe = vi
      .fn<DesktopSetup["probe"]>()
      .mockResolvedValueOnce({ ok: true, report })
      .mockResolvedValue(
        service === "unknown"
          ? { ok: false, message: "Cannot sign in" }
          : { ok: true, report: { ...report, system: { ...report.system, service: false } } },
      );
    const { user, machines, fake, unmount } = remoteSetup(report, missing, { install, probe });
    await screen.findByText(
      "Another Whaleshark server is set up on Forge. Installing replaces it.",
    );
    expect(install).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Install the server" }));
    expect(install).toHaveBeenCalledExactlyOnceWith(forgeId, "replace");
    await screen.findByText("Download failed");
    expect(screen.getByText(/Installing replaces it/)).toBeTruthy();
    const next = sshState(forgeId, { state: "not-running", connectedBefore: false });
    await act(async () => {
      machines.set([localSummary(), sshSummary(forgeId, "Forge", next)]);
      fake.setState(next);
    });
    expect(probe).toHaveBeenNthCalledWith(2, forgeId, "background");
    await user.click(screen.getByRole("button", { name: "Try again" }));
    if (service === "absent") expect(install).toHaveBeenNthCalledWith(2, forgeId);
    else expect(install).toHaveBeenNthCalledWith(2, forgeId, "replace");
    unmount();
  }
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

  const adding = { adding: true } as const;
  const service = { ...system, tools: [...system.tools], service: true };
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

  test("keeps a failure until it is dismissed or tried again, and does not repeat it at once", async () => {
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

  const failure = { ok: false, message: "Could not download.", report: available } as const;
  const later = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

  describe("tries again by itself", () => {
    beforeEach(() => void vi.useFakeTimers({ shouldAdvanceTime: true }));
    afterEach(restoreRealTimers);

    test("after a pause that grows with each failure", async () => {
      const install = vi.fn<DesktopSetup["install"]>(async () => failure);
      added(missing, { install });
      await screen.findByRole("alert");
      expect(install).toHaveBeenCalledOnce();
      await later(installPauses.first);
      expect(install).toHaveBeenCalledTimes(2);
      await later(installPauses.first);
      expect(install).toHaveBeenCalledTimes(2);
      await later(installPauses.first);
      expect(install).toHaveBeenCalledTimes(3);
      expect(install.mock.calls).toEqual([[forgeId], [forgeId, "again"], [forgeId, "again"]]);
    });

    test("a failed replacement waits for a manual retry after reconnect", async () => {
      const install = vi
        .fn<DesktopSetup["install"]>()
        .mockResolvedValueOnce({ ok: true, report: { ...available, system: service } })
        .mockResolvedValue({ ok: false, message: "Download failed" });
      const { user, turn } = added(missing, { install });
      await user.click(await screen.findByRole("button", { name: "Install the server" }));
      await screen.findByText("Download failed");
      await turn({ state: "unavailable", message: "Gone", connectedBefore: false }, adding);
      await later(installPauses.afterLoss);
      await turn(missing, adding);
      expect(install).toHaveBeenCalledTimes(2);
      await user.click(screen.getByRole("button", { name: "Try again" }));
      expect(install).toHaveBeenNthCalledWith(3, forgeId, "replace");
    });

    test("soon after a lost connection is back", async () => {
      const install = vi.fn<DesktopSetup["install"]>(async () => failure);
      const { turn } = added(missing, { install });
      await screen.findByRole("alert");
      await turn({ state: "unavailable", message: "Gone", connectedBefore: false }, adding);
      await later(installPauses.afterLoss);
      expect(install).toHaveBeenCalledOnce();
      await turn(missing, adding);
      expect(install).toHaveBeenCalledTimes(2);
    });

    test.each([
      ["was cancelled", {}, available],
      ["has a server set up another way", adding, { ...available, system: service }],
      ["cannot run a server", adding, { ...available, unsupported: "Forge runs on sparc." }],
      ["gets no server from this build", adding, { ...available, version: undefined }],
    ])("but not where the computer %s", async (_name, change, report) => {
      const { reply, turn, install } = added();
      await screen.findByText("Installing on Forge…");
      await turn(missing, change);
      await reply({ ok: true, report });
      await later(installPauses.longest * 2);
      expect(install).toHaveBeenCalledOnce();
      expect(screen.queryByText("Installing on Forge…")).toBeNull();
    });
  });

  describe("Check the connection", () => {
    async function check(report: SetupReport = available, first: SetupReply = failure) {
      const replies = [deferred<SetupReply>(), deferred<SetupReply>()];
      let count = 0;
      const install = vi.fn<DesktopSetup["install"]>(() => replies[count++]!.promise);
      const page = added(missing, { install });
      await screen.findByText("Installing on Forge…");
      await act(async () => replies[0]!.resolve({ ...first, report }));
      page.machines.mocks.check.mockResolvedValue({ outcome: "passed", detail: "Works." });
      await settings();
      await page.user.click(screen.getByRole("button", { name: "Actions for Forge" }));
      await page.user.click(await screen.findByRole("menuitem", { name: "Check the connection…" }));
      const dialog = within(
        await screen.findByRole("dialog", { name: "Check the connection to Forge" }),
      );
      await waitFor(() => expect(page.machines.mocks.retry).toHaveBeenCalled());
      await page.turn(connecting, adding);
      await page.turn(missing, adding);
      const step = await dialog.findByRole("listitem", {
        name: "Whaleshark server on Forge: Failed",
      });
      return { ...page, install, dialog, step: within(step), second: replies[1]! };
    }

    test("installs the server it does not find, and goes on by itself", async () => {
      const { user, install, dialog, step, second, progress, turn } = await check();
      expect(step.queryByText(/then try again/)).toBeNull();
      expect(step.getByRole("alert").textContent).toBe("Could not download.");
      await user.click(step.getByRole("button", { name: "Try again" }));
      expect(install).toHaveBeenCalledTimes(2);
      progress("download", { installing: true, cancellable: true });
      const runs = within(
        dialog.getByRole("listitem", { name: "Whaleshark server on Forge: Checking" }),
      );
      expect(runs.getByText("Downloading…")).toBeTruthy();
      expect(runs.getByRole("button", { name: "Cancel" })).toBeTruthy();
      await turn(connectedState(2));
      await act(async () => second.resolve({ ok: true }));
      expect(await dialog.findByText("Every step passed. The connection works.")).toBeTruthy();
    });

    test("offers Install, and says what is missing there", async () => {
      const ready = await check(available, { ok: true });
      expect(ready.step.getByRole("button", { name: "Install" })).toBeTruthy();
      ready.unmount();
      const { step } = await check({ ...available, missing: "Forge needs tar." }, { ok: true });
      expect(step.getByText("Missing tools. Forge needs tar.")).toBeTruthy();
      expect(step.getByRole("button", { name: "Install" })).toHaveProperty("disabled", true);
      expect(step.getByRole("button", { name: "Check again" })).toBeTruthy();
    });
  });

  test("does not stay at installing where it cannot start", async () => {
    const { reply, turn } = added();
    await screen.findByText("Installing on Forge…");
    await turn(missing, adding);
    await reply({ ok: true, report: { ...available, missing: "Forge needs tar." } });
    expect(screen.getByText("Missing tools. Forge needs tar.")).toBeTruthy();
    expect(screen.queryByText("Installing on Forge…")).toBeNull();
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

test.each(["rollback", "enableLinger"] as const)(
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

const older = { ...available, current: "1.0.0", previous: "0.9.0" };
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
  const rollback = vi.fn<DesktopSetup["rollback"]>(async () => ({
    ok: false,
    message: "The result is unknown.",
  }));
  const { user, machines, fake } = remoteSetup(older, connectedState(2, "1.0.0"), {
    probe,
    rollback,
    rollbackPreview: async () => ({
      ok: true,
      preview: { from: "1.0.0", to: "0.9.0", restoresBackupFrom: null },
    }),
  });
  await waitFor(() => expect(fake.waiting()).toContain("directory.subscribe"));
  await act(async () => fake.subscribed(2, { epoch: "e", seq: 1, reset: true, entities: [] }));
  await settings();
  const row = unfoldComputer("Forge");
  await user.click(await row.findByRole("button", { name: "Roll back to 0.9.0…" }));
  const dialog = within(
    await screen.findByRole("dialog", { name: "Roll back the server on Forge" }),
  );
  await user.click(await dialog.findByRole("button", { name: "Roll back" }));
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
  expect(row.getByText("Server version").nextSibling?.textContent).toBe("2.0.1");
  expect(rollback).toHaveBeenCalledOnce();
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
  expect((await row.findByText("Server version")).nextSibling?.textContent).toBe("1.0.0");
  expect(row.queryByText("Not installed")).toBeNull();
});
test("a waiting update must be cancelled before rollback", async () => {
  const { machines, fake } = remoteSetup(older, connectedState(2, "1.0.0"));
  await waitFor(() => expect(fake.waiting()).toContain("directory.subscribe"));
  await act(async () => fake.subscribed(2, { epoch: "e", seq: 1, reset: true, entities: [] }));
  await settings();
  const row = unfoldComputer("Forge");
  const button = await row.findByRole("button", { name: "Roll back to 0.9.0…" });
  await act(async () =>
    machines.set([
      localSummary(),
      sshSummary(forgeId, "Forge", sshState(forgeId, connectedState(2, "1.0.0")), {
        activity: "idle",
        update: { state: "waiting", busy: false, keepOpen: false, updateId: "aaaaaaaaaaaa" },
      }),
    ]),
  );
  expect(button.hasAttribute("disabled")).toBe(true);
  expect(row.getByText("Cancel the update before rolling back.")).toBeTruthy();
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

test.each([
  { state: "unavailable", message: "Connection refused" },
  { state: "needs-person", reason: "auth", message: "" },
  { state: "needs-person", reason: "host-key-changed", message: "" },
])("a computer that nobody can get into has no second button: %o", async (refused) => {
  const { machines, fake } = remoteSetup({ ...available, missing: "Forge needs tar." });
  const page = await settings();
  const row = within(await page.findByRole("group", { name: "Forge" }));
  expect(await row.findByRole("button", { name: "Check again" })).toBeTruthy();
  const state = sshState(forgeId, refused);
  act(() => {
    machines.set([localSummary(), sshSummary(forgeId, "Forge", state)]);
    fake.setState(state);
  });
  expect(row.queryByRole("button", { name: "Check again" })).toBeNull();
});

test.each([carriedServer.version, "1.0.0"])(
  "a stopped server without its service can reinstall over %s",
  async (current) => {
    const report = {
      ...available,
      current,
      system: { ...system, tools: [...system.tools], service: false },
    };
    const install = vi
      .fn<DesktopSetup["install"]>()
      .mockResolvedValue({ ok: false, message: "Download failed", report });
    const { user, api } = remoteSetup(
      report,
      { state: "not-running", connectedBefore: false },
      { install },
    );
    await user.click(await screen.findByRole("button", { name: "Install the server" }));
    expect(api.install).toHaveBeenCalledExactlyOnceWith(forgeId);
    await screen.findByText("Download failed");
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(install).toHaveBeenCalledTimes(2);
  },
);

test.each<[string, boolean]>([
  [carriedServer.version, false],
  [carriedServer.version, true],
  ["1.0.0", false],
  ["1.0.0", true],
])(
  "a stopped server %s with its unit can be repaired after an interrupted install (reopened=%s)",
  async (current, reopened) => {
    const report = {
      ...available,
      current,
      system: { ...system, tools: [...system.tools], service: true, linger: "yes" as const },
    };
    const install = vi.fn<DesktopSetup["install"]>().mockResolvedValue({ ok: true });
    const { user } = remoteSetup(
      report,
      { state: "not-running", connectedBefore: false },
      {
        install,
        jobs: async () =>
          reopened ? [] : [{ machine: forgeId, step: "install", installing: true }],
        resume: async () => ({ ok: false, message: "Start failed", report }),
      },
    );
    await screen.findByText(`Installed server ${report.current}`);
    expect(install).not.toHaveBeenCalled();
    expect(screen.queryByText(upToDate)).toBeNull();
    expect(screen.getByText(/Repair replaces the service/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Repair" }));
    expect(install).toHaveBeenCalledExactlyOnceWith(forgeId, "replace");
  },
);

test("only the exact release can restore a missing target", () => {
  const report = {
    ...available,
    current: carriedServer.version,
    system: { ...system, tools: [...system.tools], service: true, incomplete: true },
  };
  const state = sshState(forgeId, missing);
  expect(offer(report, state, "Forge").action).toBe("install");
  expect(offer({ ...report, current: "2.0.1+different" }, state, "Forge").action).toBeUndefined();
  expect(offer(report, sshState(forgeId, connectedState(2)), "Forge").action).toBeUndefined();
});

test("a resumed replacement keeps confirmation on retry", async () => {
  const report = { ...available, system: { ...system, tools: [...system.tools], service: true } };
  const job = { machine: forgeId, step: "download" as const, installing: true, replace: true };
  const { user, api } = remoteSetup(report, missing, {
    jobs: async () => [job],
    resume: async () => ({ ok: false, message: "Download failed", report }),
  });
  await screen.findByText("Download failed");
  await user.click(screen.getByRole("button", { name: "Try again" }));
  expect(api.install).toHaveBeenCalledExactlyOnceWith(forgeId, "replace");
});

test("a missing target cannot run rollback", async () => {
  remoteSetup({
    ...available,
    current: carriedServer.version,
    previous: "1.0.0",
    system: { ...system, tools: [...system.tools], service: true, incomplete: true },
  });
  await screen.findByText(/Installing replaces it/);
  expect(screen.queryByRole("button", { name: /Roll back/ })).toBeNull();
});

test("a failed attachment can be repaired after checking the entry file", async () => {
  const { user, api } = remoteSetup(
    {
      ...available,
      current: carriedServer.version,
      system: { ...system, tools: [...system.tools], service: true, incomplete: true },
    },
    { state: "unavailable", connectedBefore: true, message: "Cannot load the entry file" },
    { install: vi.fn(async () => ({ ok: false as const, message: "Download failed" })) },
  );
  await user.click(await screen.findByRole("button", { name: "Check again" }));
  await user.click(await screen.findByRole("button", { name: "Install the server" }));
  expect(api.install).toHaveBeenCalledExactlyOnceWith(forgeId, "replace");
  await screen.findByText("Download failed");
  await user.click(screen.getByRole("button", { name: "Try again" }));
  expect(api.install).toHaveBeenNthCalledWith(2, forgeId, "replace");
});

test("a missing server and an installed version never appear together after a check", async () => {
  const { user, api } = remoteSetup();
  await screen.findByText("Whaleshark is not installed on Forge.");
  vi.mocked(api.probe).mockResolvedValue({ ok: true, report: { current: "2.0.1" } });
  await user.click(await screen.findByRole("button", { name: "Check again" }));
  await screen.findByText(/carries no server release/);
  expect(screen.getByText("Installed server 2.0.1")).toBeTruthy();
  expect(screen.queryByText(/Whaleshark is not installed/)).toBeNull();
  vi.mocked(api.probe).mockResolvedValue({
    ok: true,
    report: { ...available, current: carriedServer.version },
  });
  await user.click(screen.getByRole("button", { name: "Check again" }));
  expect(screen.queryByText(/carries no server release/)).toBeNull();
  expect(screen.queryByText(upToDate)).toBeNull();
  expect(screen.getByText(/Installed server/)).toBeTruthy();
  expect(screen.queryByText(/Whaleshark is not installed/)).toBeNull();
});

test("a failed check clears when the computer connects", async () => {
  const { machines, fake } = remoteSetup(available, offline, {
    probe: async (id) =>
      id === forgeId
        ? { ok: false, message: "The check was cut off." }
        : { ok: true, report: { current: null } },
  });
  await screen.findByText("The check was cut off.");
  const dialog = await settings();
  unfoldComputer("Forge");
  const connected = sshState(forgeId, connectedState(2));
  act(() => {
    machines.set([localSummary(), sshSummary(forgeId, "Forge", connected)]);
    fake.setState(connected);
  });
  expect(dialog.queryAllByText("The check was cut off.")).toHaveLength(0);
});

test("a late automatic Windows check does not ask for a password beside Connected", async () => {
  const check = deferred<SetupReply>();
  const probe = vi.fn<DesktopSetup["probe"]>(async (id) =>
    id === forgeId ? check.promise : { ok: true, report: { current: null } },
  );
  const { user } = remoteSetup(available, connectedState(2), { probe }, false);
  const row = within((await settings()).getByRole("group", { name: "Forge" }));
  await waitFor(() => expect(probe).toHaveBeenCalledWith(forgeId, "background"));
  await act(async () => check.resolve({ ok: false, message: "SSH needs you to sign in." }));
  expect(row.queryByRole("button", { name: "Check again" })).toBeNull();
  expect(row.queryByText("SSH needs you to sign in.")).toBeNull();
  unfoldComputer("Forge");
  await user.click(row.getByRole("button", { name: "Check again" }));
  expect(await row.findByText("SSH needs you to sign in.")).toBeTruthy();
});

test("a newer installation replaces the missing description after Check again", async () => {
  const { user, api } = remoteSetup();
  await screen.findByText("Whaleshark is not installed on Forge.");
  vi.mocked(api.probe).mockResolvedValue({
    ok: true,
    report: { ...available, current: "3.0.0", system: { ...system, tools: [...system.tools] } },
  });
  await user.click(await screen.findByRole("button", { name: "Check again" }));
  await screen.findByText(/newer than this app/);
  expect(screen.getByRole("button", { name: "Keep it running" })).toBeTruthy();
  expect(screen.queryByText(/Whaleshark is not installed/)).toBeNull();
  const row = within((await settings()).getByRole("group", { name: "Forge" }));
  expect(await row.findByText("Server installed")).toBeTruthy();
  expect(row.queryByText(/Whaleshark is not installed/)).toBeNull();
});
