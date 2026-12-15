import { act, screen, waitFor, within } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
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
    cancelUpdate: vi.fn(success),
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
  await user.click(root.getByRole("button", { name: update }));
  return screen.findByRole("button", { name: "Update now" });
}

function setup(state: ServerState, changes: Desktop = {}) {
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
  await confirmInstall(user);
  expect(install).toHaveBeenCalledOnce();
  const dialog = await settings(user);
  expect(dialog.getByText("Installing…")).toBeTruthy();
  expect(dialog.getByRole("button", { name: "Install the server" }).hasAttribute("disabled")).toBe(
    true,
  );
  expect(dialog.getByText("App version")).toBeTruthy();
  expect(dialog.getByText(app.version + " (development build)")).toBeTruthy();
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
  act(() => machines.set(setActivity("busy")));
  const dialog = await settings(user);
  const button = await openUpdate(user, dialog);
  expect(button.hasAttribute("disabled")).toBe(true);
  expect(
    screen.getByText("A session is working on this computer. Update when it finishes."),
  ).toBeTruthy();
  act(() => machines.set(setActivity("idle")));
  act(() => fake.changed(1, "e1", 1, 2, [sessionEntity("s", 2, { state: "done" })]));
  expect(button.hasAttribute("disabled")).toBe(false);
  expect(install).not.toHaveBeenCalled();
  await user.click(button);
  expect(api.update).toHaveBeenCalledExactlyOnceWith("local", "now");
  expect(install).not.toHaveBeenCalled();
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

test("the local update waits for the directory even when the server lacks it", async () => {
  const { user, fake } = setup(connectedState(1));
  const dialog = await settings(user);
  const button = await openUpdate(user, dialog);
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
  const dialog = await settings(user);
  expect((await openUpdate(user, dialog)).hasAttribute("disabled")).toBe(true);
  await user.keyboard("{Escape}");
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
  const button = await openUpdate(user, await settings(user));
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
  const dialog = await settings(user);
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
const available = { current: null, version: carriedServer.version, size: 512 };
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
) {
  const remote = sshState(forgeId, state);
  const list = (activity: "idle" | "busy") => [
    localSummary(),
    sshSummary(forgeId, "Forge", remote, { activity }),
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
    ...setup(remote, { setup: api, machines: machines.part, sshMultiplexing }),
    api,
    machines,
    busy: () => act(() => machines.set(list("busy"))),
    progress: (step: Progress["step"], waiting = false) =>
      act(() => notify({ machine: forgeId, step, waiting })),
  };
}

test.each<[Partial<SetupReport>, string, boolean]>([
  [{ version: undefined }, "This build of the app carries no server release.", false],
  [{ unsupported: "Forge runs on sparc." }, "Not supported. Forge runs on sparc.", false],
  [{ current: "3.0.0" }, "The server on Forge is newer than this app. Update this app.", false],
  [{ current: "2.0.1+other" }, "Current", false],
  [{ missing: "Forge needs tar." }, "Missing tools. Forge needs tar.", true],
])("the setup state for %j", async (fields, text, disabled) => {
  const { api, user } = remoteSetup({ ...available, ...fields });
  await screen.findByText(text);
  const button = screen.queryByRole("button", { name: "Install the server" });
  if (disabled) expect(button?.hasAttribute("disabled")).toBe(true);
  else expect(button).toBeNull();
  expect(screen.queryByRole("button", { name: update })).toBeNull();
  expect(api.probe).toHaveBeenCalledExactlyOnceWith(forgeId, "background");
  await user.click(screen.getByRole("button", { name: "Check again" }));
  expect(api.probe).toHaveBeenLastCalledWith(forgeId);
});
test.each([true, false, undefined])(
  "the remote warning follows the sharing capability %s",
  async (sshMultiplexing) => {
    const { user, api } = remoteSetup(available, missing, {}, sshMultiplexing);
    await user.click(await screen.findByRole("button", { name: "Check again" }));
    expect(api.probe).toHaveBeenLastCalledWith(forgeId);
    (await screen.findByRole("button", { name: "Install the server" })).focus();
    await user.keyboard("{Enter}");
    const dialog = await screen.findByRole("dialog", { name: "Install the server on Forge" });
    expect(
      dialog.textContent?.includes(
        "Windows opens a new SSH connection for each step. Forge may ask you to sign in again.",
      ),
    ).toBe(sshMultiplexing === false);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  },
);
test("the bridge accepts only boolean sharing capabilities", () => {
  for (const value of [false, true, "false", null, 0, undefined])
    expect(readDesktop({ sshMultiplexing: value }).sshMultiplexing).toBe(
      typeof value === "boolean" ? value : undefined,
    );
});

test("a keyboard install returns focus, explains both folders and keeps progress in Settings", async () => {
  const result = deferred<SetupReply>();
  const install = vi.fn(() => result.promise);
  const { user, progress } = remoteSetup(available, missing, { install });
  const button = await screen.findByRole("button", { name: "Install the server" });
  button.focus();
  await user.keyboard("{Enter}");
  const title = "Install the server on Forge";
  const dialog = await screen.findByRole("dialog", { name: title });
  expect(dialog.textContent).toContain("512 bytes");
  expect(dialog.textContent).toContain("~/.local/share/whaleshark/server");
  expect(dialog.textContent).toContain("~/.whaleshark");
  expect(dialog.textContent).toContain("user service");
  expect(dialog.textContent).toContain("checkout");
  await user.keyboard("{Escape}");
  expect(install).not.toHaveBeenCalled();
  await waitFor(() => expect(document.activeElement === button).toBe(true));
  await user.click(button);
  await user.click(
    within(await screen.findByRole("dialog", { name: title })).getByRole("button", {
      name: "Install the server",
    }),
  );
  expect(install).toHaveBeenCalledExactlyOnceWith(forgeId);
  for (const step of ["space", "download", "verify", "unpack", "install", "cleanup"] as const) {
    progress(step);
    expect(screen.getByText(stepNames[step] + "…").getAttribute("role")).toBe("status");
  }
  const page = await settings(user);
  expect(page.getByText("Cleaning up…")).toBeTruthy();
  await act(async () => result.resolve({ ok: false, message: "<img src=x> & failed" }));
  expect(page.getByRole("alert").textContent).toBe("<img src=x> & failed");
  expect(page.getByRole("alert").querySelector("img")).toBeNull();
  await user.keyboard("{Escape}");
  expect(screen.getByRole("alert").textContent).toBe("<img src=x> & failed");
});
const incompatible = {
  state: "incompatible",
  server: { name: "server", version: "1.0.0" },
  serverProtocol: 1,
  appProtocol: 2,
};
const older = { ...available, current: "1.0.0", previous: "0.9.0" };
test.each([incompatible, { ...missing, reason: "old" }])(
  "only separate confirmation can update %j",
  async (state) => {
    const { user, api } = remoteSetup(older, state);
    await screen.findByText("Older");
    expect(screen.queryByText(/Roll back to/)).toBeNull();
    const warn = async () => {
      const now = await openUpdate(user, within(document.body));
      expect(screen.queryByText("Update when idle")).toBeNull();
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
  },
);
test.each([
  { state: "unavailable", message: "Offline", connectedBefore: false },
  { state: "needs-person", reason: "auth", message: "Sign in" },
  offline,
  { ...incompatible, serverProtocol: 3 },
])("no exception for %j", async (state) => {
  const { user } = remoteSetup(older, state);
  await screen.findByRole("button", { name: /^Connection: Forge/ });
  const row = within((await settings(user)).getByRole("group", { name: "Forge" }));
  await row.findByText("Installed server 1.0.0");
  if ("serverProtocol" in state) {
    expect(row.queryByText(update)).toBeNull();
    expect(row.getByText(/newer than this app/)).toBeTruthy();
  } else {
    expect((await openUpdate(user, row)).hasAttribute("disabled")).toBe(true);
    expect(screen.getByText(/cannot tell whether Forge is idle/)).toBeTruthy();
  }
  expect(screen.queryByText("Update anyway")).toBeNull();
});
test("the wait stays on the named row and the picker can cancel it", async () => {
  const result = deferred<SetupReply>();
  const updateServer = vi.fn(() => result.promise);
  const { user, api, progress } = remoteSetup(older, missing, { update: updateServer });
  await screen.findByText("Older");
  const now = await openUpdate(user, within(document.body));
  expect(now.hasAttribute("disabled")).toBe(true);
  await user.click(screen.getByRole("button", { name: "Update when idle" }));
  expect(updateServer).toHaveBeenCalledExactlyOnceWith(forgeId, "idle");
  progress("update", true);
  const page = await settings(user);
  expect(page.getByText("Update waiting for idle")).toBeTruthy();
  expect(page.getByRole("button", { name: "Update now" }).hasAttribute("disabled")).toBe(true);
  await user.keyboard("{Escape}");
  screen.getByRole("button", { name: /^Connection: Forge/ }).focus();
  await user.keyboard("{Enter}");
  const menu = within(await screen.findByRole("menu"));
  expect(menu.getByText(/Update waiting for idle/)).toBeTruthy();
  expect(
    menu.getByRole("menuitem", { name: /Connection: Forge, .*Update waiting for idle/ }),
  ).toBeTruthy();
  expect(menu.getByRole("menuitem", { name: "Update now on Forge" })).toBeTruthy();
  await user.click(menu.getByRole("menuitem", { name: "Cancel update on Forge" }));
  expect(api.cancelUpdate).toHaveBeenCalledExactlyOnceWith(forgeId);
  await act(async () => result.resolve({ ok: true, message: "Update cancelled." }));
  expect(screen.queryByText("Update waiting for idle")).toBeNull();
});
test.each(["20260301T000000Z", null, "failed"])("preview before rollback with %s", async (time) => {
  const reason = "No matching backup is kept, so the older server cannot open the database.";
  const rollbackPreview = vi.fn<DesktopSetup["rollbackPreview"]>(async () =>
    time === "failed"
      ? { ok: false, message: reason }
      : { ok: true, preview: { from: "1.0.0", to: "0.8.0", restoresBackupFrom: time } },
  );
  const { user, api, busy, fake } = remoteSetup(older, connectedState(2, "1.0.0"), {
    rollbackPreview,
  });
  await waitFor(() => expect(fake.waiting()).toContain("directory.subscribe"));
  await act(async () => fake.subscribed(2, { epoch: "e", seq: 1, reset: true, entities: [] }));
  const row = within((await settings(user)).getByRole("group", { name: "Forge" }));
  await user.click(await row.findByRole("button", { name: "Roll back to 0.9.0…" }));
  const dialog = within(
    await screen.findByRole("dialog", { name: "Roll back the server on Forge" }),
  );
  expect(rollbackPreview).toHaveBeenCalledExactlyOnceWith(forgeId);
  if (time === "failed") {
    expect(dialog.getByRole("alert").textContent).toBe(reason);
    expect(dialog.queryByText("Roll back")).toBeNull();
    return;
  }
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
});
test("only a confirmed request tries lingering", async () => {
  const { user, api } = remoteSetup({ ...older, system: { ...system, tools: [...system.tools] } });
  await screen.findByText(/server stops when you log out of Forge/);
  await user.click(screen.getByRole("button", { name: "Turn on lingering" }));
  expect(api.enableLinger).not.toHaveBeenCalled();
  const dialog = within(await screen.findByRole("dialog", { name: "Turn on lingering on Forge" }));
  await user.click(dialog.getByRole("button", { name: "Turn on lingering" }));
  expect(api.enableLinger).toHaveBeenCalledExactlyOnceWith(forgeId);
});
test("setup reads checked results and forwards only known progress", async () => {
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
  const row = within((await settings(user)).getByRole("group", { name: "Forge" }));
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
  expect(row.getByText("Installed server 2.0.1")).toBeTruthy();
  expect(updateServer).toHaveBeenCalledOnce();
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
  await act(async () => result.resolve({ ok: true, message: "Update cancelled.", report: older }));
  expect(screen.queryByText("Update waiting for idle")).toBeNull();
  expect(screen.getByText("Update cancelled.")).toBeTruthy();
});
test("the local installer carries its checked version back through the desktop bridge", async () => {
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
    .mockResolvedValueOnce({ ok: true, message: "Rolled back.", report: older });
  const { user, fake } = remoteSetup(older, connectedState(2, "1.0.0"), {
    rollbackPreview,
    rollback,
  });
  await waitFor(() => expect(fake.waiting()).toContain("directory.subscribe"));
  await act(async () => fake.subscribed(2, { epoch: "e", seq: 1, reset: true, entities: [] }));
  const row = within((await settings(user)).getByRole("group", { name: "Forge" }));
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
  expect(row.getByText("Rolled back.")).toBeTruthy();
});
