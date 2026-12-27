import { act, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vite-plus/test";
import {
  type Desktop,
  type DesktopLinux,
  type DesktopSetup,
  type LinuxSetup,
  type LinuxState,
  type NotInstalledReason,
  readDesktop,
  type ServerState,
  type SetupReport,
} from "../desktop";
import { openAddProject } from "../shell";
import { finishGettingStarted } from "../start";
import { renderApp } from "../test/app";
import { openConnections } from "../test/connection-notice";
import {
  fakeMachines,
  forgeId,
  localSummary,
  sshState,
  sshSummary,
  unfoldComputer,
} from "../test/machines";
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
  options: {
    systems?: LinuxState["systems"];
    report?: SetupReport;
    others?: boolean;
    setup?: LinuxSetup;
  } = {},
) {
  const { systems = [ubuntu], report: info = report } = options;
  const told = new Set<(state: LinuxState) => void>();
  const now = (going?: LinuxSetup) => ({
    systems,
    chosen: systems[0]?.id ?? null,
    ...(going && { setup: going }),
  });
  const linux = {
    state: vi.fn(async () => now(options.setup)),
    onChange: vi.fn((listener: (state: LinuxState) => void) => {
      told.add(listener);
      return () => told.delete(listener);
    }),
    choose: vi.fn(),
    folder: vi.fn<DesktopLinux["folder"]>(async () => ({ path: "/mnt/c/Users/me/site" })),
    enableSystemd: vi.fn<DesktopLinux["enableSystemd"]>(async () => ({ ok: true })),
    setUp: vi.fn(),
    restartWindows: vi.fn(async () => true),
  } satisfies DesktopLinux;
  const goes = (going?: LinuxSetup) =>
    act(() => {
      for (const listener of told) listener(now(going));
    });
  const done = async () => ({ ok: true as const });
  const api = {
    jobs: async () => [],
    resume: vi.fn(done),
    probe: vi.fn(async () => ({ ok: true as const, report: info })),
    install: vi.fn(done),
    update: vi.fn(done),
    hurryUpdate: vi.fn(done),
    updateStops: vi.fn(async () => false),
    cancelUpdate: vi.fn(done),
    cancelInstall: vi.fn(done),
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
  return { ...rendered, linux, api, fake, goes };
}

const step = () => screen.findByRole("region", { name: "This computer" });

test.each(["2.0.0", "1.0.0"])(
  "a stopped server %s in Linux on Windows can be repaired after the unit was written",
  async (current) => {
    const { user, api } = setup(
      { ...onLocal, state: "not-running", connectedBefore: false },
      { report: { ...report, current, system: { ...system, service: true } } },
    );
    const here = within(await step());
    await user.click(await here.findByRole("button", { name: "Repair" }));
    const dialog = within(await screen.findByRole("dialog"));
    await user.click(dialog.getByRole("button", { name: "Install the server" }));
    expect(api.install).toHaveBeenCalledExactlyOnceWith("local");
  },
);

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
  const folders = dialog.getByText("Details").closest("details")!;
  expect(folders.open).toBe(false);
  expect(folders.textContent).toContain("~/.local/share/whaleshark/server");
  await user.click(dialog.getByRole("button", { name: "Install the server" }));
  expect(api.install).toHaveBeenCalledExactlyOnceWith("local");
  expect(here.queryByText(/when you log out/)).toBeNull();
});

test("a server that starts is not called missing, and a failed install opens the folders", async () => {
  const { user, api, fake } = setup(missing("missing"));
  const here = within(await step());
  expect(await here.findByText("Not installed")).toBeTruthy();
  api.install.mockResolvedValueOnce({ ok: false, message: "No space left.", report } as never);
  const open = async () => {
    await user.click(here.getByRole("button", { name: "Install the server" }));
    return within(await screen.findByRole("dialog"));
  };
  await user.click((await open()).getByRole("button", { name: "Install the server" }));
  await here.findByText("No space left.");
  const again = await open();
  expect(again.getByText("Details").closest("details")!.open).toBe(true);
  await user.click(again.getByRole("button", { name: "Cancel" }));
  await act(async () => fake.setState({ ...onLocal, state: "connecting", starting: true }));
  expect(await here.findByText(/is starting\./)).toBeTruthy();
  expect(here.queryByText("Not installed")).toBeNull();
  expect(here.queryByRole("button", { name: "Install the server" })).toBeNull();
});

test("several Linux systems are offered, with the one Windows starts chosen", async () => {
  const { user, linux } = setup(missing("missing"), { systems: [ubuntu, debian] });
  const select = await within(await step()).findByRole("combobox", { name: "Linux system" });
  expect(select.textContent).toContain("Ubuntu");
  await user.click(select);
  await user.click(await screen.findByRole("option", { name: "Debian & more" }));
  expect(linux.choose).toHaveBeenCalledExactlyOnceWith(debian.id);
});

test("keeps Try again while waiting for the connection to notice Linux is gone", async () => {
  setup(missing("no-systemd"), { systems: [] });
  const here = within(await step());
  expect(here.queryByRole("button", { name: "Turn it on" })).toBeNull();
  expect(here.getByRole("button", { name: "Try again" })).toBeTruthy();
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
  expect(linux.enableSystemd).toHaveBeenCalledExactlyOnceWith(ubuntu.id);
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

test("Linux is set up only after the person read what that means", async () => {
  const { user, linux, goes } = setup(missing("no-linux"), { systems: [] });
  const here = within(await step());
  await user.click(await here.findByRole("button", { name: "Set up Linux on this computer" }));
  const dialog = within(await screen.findByRole("dialog"));
  expect(dialog.getByText(/part of Windows from Microsoft/)).toBeTruthy();
  expect(dialog.getByText("It downloads about 760 MB.")).toBeTruthy();
  expect(dialog.getByText(/asks for permission/)).toBeTruthy();
  expect(dialog.getByText(/may need a restart/)).toBeTruthy();
  expect(dialog.getByText(/reach your Windows files and start Windows programs/)).toBeTruthy();
  expect(linux.setUp).not.toHaveBeenCalled();
  await user.click(dialog.getByRole("button", { name: "Set up Linux" }));
  expect(linux.setUp).toHaveBeenCalledOnce();
  goes({ step: "download", received: 92_000_000, total: 368_000_000 });
  expect(here.getByRole("status").textContent).toContain("25% of 368 MB");
  expect(here.queryByRole("button", { name: "Try again" })).toBeNull();
  goes({ step: "failed", message: "Virtualisation is off." });
  expect(here.getByRole("alert").textContent).toBe("Virtualisation is off.");
  await user.click(here.getByRole("button", { name: "Try again" }));
  expect(linux.setUp).toHaveBeenCalledTimes(2);
});

test("Windows restarts only when asked, and a refusal is said", async () => {
  const { user, linux } = setup(missing("no-linux"), { systems: [], setup: { step: "restart" } });
  const here = within(await step());
  const button = await here.findByRole("button", { name: "Restart Windows" });
  expect(here.getByText(/Save your work in other programs first/)).toBeTruthy();
  expect(linux.restartWindows).not.toHaveBeenCalled();
  linux.restartWindows.mockResolvedValueOnce(false);
  await user.click(button);
  expect((await here.findByRole("alert")).textContent).toContain("did not restart");
});

test("Connections shows one Try again after Linux could not be set up", async () => {
  const { user, linux } = setup(missing("no-linux"), {
    systems: [],
    setup: { step: "failed", message: "No." },
  });
  openConnections();
  const row = within(await screen.findByRole("group", { name: "This computer" }));
  expect(await row.findByRole("alert")).toBeTruthy();
  await user.click(row.getByRole("button", { name: "Try again" }));
  expect(linux.setUp).toHaveBeenCalledOnce();
});

test("the app opens where Linux is being set up, also for someone past Getting started", async () => {
  finishGettingStarted();
  setup(missing("no-linux"), { systems: [], setup: { step: "linux" } });
  expect(await within(await step()).findByText(/installing Ubuntu/)).toBeTruthy();
});

test("one main button and a quiet one show, and the rest is under Details", async () => {
  setup(missing("missing"));
  const here = within(await step());
  await here.findByRole("button", { name: "Install the server" });
  expect(here.getByText(/runs your agents, in Linux on this computer/)).toBeTruthy();
  const folded = here.getByText("Details").closest("details")!;
  const names = (within_: HTMLElement[]) => within_.map((button) => button.textContent);
  const buttons = here.getAllByRole("button").filter((button) => !folded.contains(button));
  expect(names(buttons)).toEqual(["Install the server", "Try again"]);
  expect(names(within(folded).getAllByRole("button", { hidden: true }))).toEqual([
    "Check the connection",
    "Check again",
  ]);
});

test("Connections says what happens when the app closes, and offers to add a phone", async () => {
  setup(connectedState(1), { systems: [ubuntu, debian] });
  await flush();
  openConnections();
  const row = within(await screen.findByRole("group", { name: "This computer" }));
  expect(await screen.findByRole("button", { name: "Add a phone" })).toBeTruthy();
  expect(row.queryByRole("combobox")).toBeNull();
  unfoldComputer("This computer");
  expect(row.getByText(/agents that are working finish first/)).toBeTruthy();
  expect(await row.findByRole("combobox", { name: "Linux system" })).toBeTruthy();
  expect(row.queryByRole("button", { name: "Check again" })).toBeNull();
  expect(screen.queryByText(/port forwarding/i)).toBeNull();
});

test("a Windows folder is chosen in the dialog of Windows, with a word about its speed", async () => {
  const { user, linux, fake } = setup(connectedState(1));
  await flush();
  await act(async () => fake.subscribed(1, { epoch: "e", seq: 1, reset: true, entities: [] }));
  act(() => openAddProject("start", "local"));
  const elsewhere = await screen.findByRole("button", { name: /^Look elsewhere on/ });
  await waitFor(() => expect(elsewhere.hasAttribute("disabled")).toBe(false));
  await user.click(elsewhere);
  const dialog = within(await screen.findByRole("dialog", { name: /^Look elsewhere on/ }));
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
    setUp: () => {},
    restartWindows: async (): Promise<unknown> => "yes",
  };
  const linux = readDesktop({ linux: raw }).linux!;
  expect(await linux.state()).toEqual({ systems: [ubuntu], chosen: null });
  expect(await linux.folder()).toHaveProperty("message");
  raw.folder.mockResolvedValueOnce(undefined);
  expect(await linux.folder()).toBeUndefined();
  expect(await linux.enableSystemd(ubuntu.id)).toMatchObject({ ok: false });
  expect(await linux.restartWindows()).toBe(false);
  expect(readDesktop({ linux: { ...raw, choose: undefined } }).linux).toBeUndefined();
});
