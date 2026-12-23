import { act, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vite-plus/test";
import {
  type Desktop,
  type DesktopLinux,
  type DesktopSetup,
  type LinuxState,
  type NotInstalledReason,
  readDesktop,
  type ServerState,
  type SetupReport,
} from "../desktop";
import { openAddProject } from "../shell";
import { renderApp } from "../test/app";
import { openConnections } from "../test/connection-notice";
import { fakeMachines, forgeId, localSummary, sshState, sshSummary } from "../test/machines";
import { connectedState, fakeServer, flush, onLocal, result, sourceOf } from "../test/server";

beforeEach(() => localStorage.clear());

const ubuntu = { id: "{1}", name: "Ubuntu" };
const debian = { id: "{2}", name: "Debian & more" };
const missing = (reason: NotInstalledReason): ServerState => ({
  ...onLocal,
  state: "not-installed",
  reason,
});
const system: NonNullable<SetupReport["system"]> = {
  os: "Linux",
  arch: "x86_64",
  libc: "glibc 2.39",
  systemd: true,
  linger: "no",
  fetch: "curl",
  tools: [],
  free: 9e6,
};
const report: SetupReport = { current: null, version: "2.0.0", size: 1_000_000, system };

function setup(
  state: ServerState,
  options: { systems?: LinuxState["systems"]; report?: SetupReport; others?: boolean } = {},
) {
  const { systems = [ubuntu], report: info = report } = options;
  const linux = {
    state: vi.fn(async () => ({ systems, chosen: systems[0]?.id ?? null })),
    onChange: vi.fn(() => () => {}),
    choose: vi.fn(),
    folder: vi.fn<DesktopLinux["folder"]>(async () => ({ path: "/mnt/c/Users/me/site" })),
    enableSystemd: vi.fn<DesktopLinux["enableSystemd"]>(async () => ({ ok: true })),
  } satisfies DesktopLinux;
  const done = async () => ({ ok: true as const });
  const api = {
    jobs: async () => [],
    resume: vi.fn(done),
    probe: vi.fn(async () => ({ ok: true as const, report: info })),
    install: vi.fn(done),
    update: vi.fn(done),
    cancelUpdate: vi.fn(done),
    rollbackPreview: vi.fn(done),
    rollback: vi.fn(done),
    enableLinger: vi.fn(done),
    onProgress: () => () => {},
  } satisfies DesktopSetup;
  const fake = fakeServer(state);
  const machines = fakeMachines([
    localSummary(state.state === "no-machine" ? undefined : state),
    ...(options.others ? [sshSummary(forgeId, "Forge", sshState(forgeId, connectedState(2)))] : []),
  ]);
  const desktop: Desktop = {
    platform: "windows",
    localServer: true,
    sshMultiplexing: false,
    linux,
    server: fake.server,
    machines: machines.part,
    setup: api,
  };
  const rendered = renderApp({ source: sourceOf(fake), desktop, fresh: true });
  return { ...rendered, linux, api, fake };
}

const step = () => screen.findByRole("region", { name: "This computer" });

test("one press installs the server in the only Linux system, and says what is added first", async () => {
  const { user, api } = setup(missing("missing"), {
    report: { ...report, adds: ["curl", "ca-certificates"] },
  });
  const here = within(await step());
  expect(here.queryByRole("combobox")).toBeNull();
  await user.click(await here.findByRole("button", { name: "Install the server" }));
  const dialog = within(await screen.findByRole("dialog"));
  expect(dialog.getByText(/lacks curl, ca-certificates/)).toBeTruthy();
  expect(dialog.queryByText(/SSH/)).toBeNull();
  await user.click(dialog.getByRole("button", { name: "Install the server" }));
  expect(api.install).toHaveBeenCalledExactlyOnceWith("local");
  expect(here.queryByText(/when you log out/)).toBeNull();
});

test("several Linux systems are offered, with the one Windows starts chosen", async () => {
  const { user, linux } = setup(missing("missing"), { systems: [ubuntu, debian] });
  const select = await within(await step()).findByRole("combobox", { name: "Linux system" });
  expect(select.textContent).toContain("Ubuntu");
  await user.click(select);
  await user.click(await screen.findByRole("option", { name: "Debian & more" }));
  expect(linux.choose).toHaveBeenCalledExactlyOnceWith(debian.id);
});

test("systemd is turned on only after the warning that Linux restarts", async () => {
  const { user, linux, api } = setup(missing("no-systemd"));
  linux.enableSystemd.mockResolvedValueOnce({ ok: false, message: "Choose another one." });
  const here = within(await step());
  await user.click(await here.findByRole("button", { name: "Turn it on" }));
  const dialog = within(await screen.findByRole("dialog"));
  expect(dialog.getByText(/Everything that runs in it now stops/)).toBeTruthy();
  expect(linux.enableSystemd).not.toHaveBeenCalled();
  await user.click(dialog.getByRole("button", { name: "Turn on and restart Ubuntu" }));
  expect(linux.enableSystemd).toHaveBeenCalledOnce();
  expect((await here.findByRole("alert")).textContent).toBe("Choose another one.");
  expect(api.probe).not.toHaveBeenCalled();
});

test("without Linux it says so and offers another computer", async () => {
  const { api } = setup(missing("no-linux"), { systems: [] });
  const here = within(await step());
  expect(await here.findByText("This computer has no Linux yet.")).toBeTruthy();
  expect(here.getByRole("button", { name: "Add a connection" })).toBeTruthy();
  expect(here.queryByRole("button", { name: "Install the server" })).toBeNull();
  expect(api.probe).not.toHaveBeenCalled();
});

test("Connections says what happens when the app closes, and that no phone can come in", async () => {
  setup(connectedState(1), { systems: [ubuntu, debian] });
  await flush();
  openConnections();
  const row = within(await screen.findByRole("group", { name: "This computer" }));
  expect(await row.findByText(/phone cannot reach the server on this computer yet/)).toBeTruthy();
  expect(row.getByText(/agents that are working finish first/)).toBeTruthy();
  expect(row.getByRole("combobox", { name: "Linux system" })).toBeTruthy();
  expect(row.queryByRole("button", { name: "Add a phone" })).toBeNull();
});

test("a Windows folder is chosen in the dialog of Windows, with a word about its speed", async () => {
  const { user, linux, fake } = setup(connectedState(1));
  await flush();
  act(() => openAddProject("start", "local", "existing"));
  const dialog = within(await screen.findByRole("dialog", { name: "Add project" }));
  const button = dialog.getByRole("button", { name: "Choose a Windows folder…" });
  await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
  await user.click(button);
  await waitFor(() =>
    expect(fake.waiting().filter((name) => name === "folders.list").length).toBeGreaterThan(0),
  );
  while (fake.waiting().includes("folders.list")) {
    fake.replyTo(
      "folders.list",
      result({
        path: "/mnt/c/Users/me/site",
        parent: "/mnt/c/Users/me",
        home: "/home/me",
        entries: [],
      }),
    );
    await flush();
  }
  expect(await dialog.findByText(/slower in a folder on a Windows drive/)).toBeTruthy();
  expect((dialog.getByLabelText("Folder") as HTMLInputElement).value).toBe("/mnt/c/Users/me/site");
  linux.folder.mockResolvedValueOnce({ message: "Ubuntu cannot reach that folder." });
  await user.click(button);
  expect((await dialog.findByRole("alert")).textContent).toContain("cannot reach");
});

test("the reader takes only well formed answers", async () => {
  const raw = {
    state: async (): Promise<unknown> => ({
      systems: [ubuntu, { id: 1, name: "x" }, null],
      chosen: "{9}",
    }),
    onChange: () => () => {},
    choose: () => {},
    folder: vi.fn(async (): Promise<unknown> => ({ path: "C:\\x" })),
    enableSystemd: async (): Promise<unknown> => "yes",
  };
  const linux = readDesktop({ linux: raw }).linux!;
  expect(await linux.state()).toEqual({ systems: [ubuntu], chosen: null });
  expect(await linux.folder()).toHaveProperty("message");
  raw.folder.mockResolvedValueOnce(undefined);
  expect(await linux.folder()).toBeUndefined();
  expect(await linux.enableSystemd()).toMatchObject({ ok: false });
  expect(readDesktop({ linux: { ...raw, choose: undefined } }).linux).toBeUndefined();
});
