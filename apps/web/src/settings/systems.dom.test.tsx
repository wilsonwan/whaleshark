import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, test, vi } from "vite-plus/test";
import { readDesktop, type BackgroundState, type Desktop, type DesktopPlatform } from "../desktop";
import { openSettings } from "../shell";
import { createWorkspace, renderApp } from "../test/app";
import { categoriesOn, existsOn } from "./pages";
import { findSettings } from "./search";

const systems: { system: string; platform: DesktopPlatform; windows: boolean }[] = [
  { system: "Windows", platform: "windows", windows: true },
  { system: "Linux", platform: "linux", windows: false },
];

const start = (platform: DesktopPlatform) => {
  const desktop: Desktop = { platform };
  return renderApp({ desktop, workspace: createWorkspace(desktop) });
};
const pages = () => within(screen.getByRole("navigation", { name: "Settings pages" }));

describe.each(systems)("on $system", ({ platform, windows }) => {
  test("the list has the Windows page only on Windows, and the other pages everywhere", async () => {
    start(platform);
    act(() => openSettings("connections"));
    const dialog = within(await screen.findByRole("group", { name: "Connections" }));
    const names = pages()
      .getAllByRole("button")
      .map((button) => button.textContent);
    expect(names).toHaveLength(windows ? 16 : 15);
    expect(names.includes("Windows")).toBe(windows);
    expect(dialog.queryByText(/port forwarding/i)).toBeNull();
  });

  test("a link to the page opens it, or the first page without a reason that is not for it", async () => {
    start(platform);
    act(() => openSettings("windows", "Allow port forwarding", "Turn this on first."));
    await screen.findByRole("group", { name: windows ? "Windows" : "General" });
    expect(!!screen.queryByText("Turn this on first.")).toBe(windows);
    expect(
      pages()
        .getByRole("button", { name: windows ? "Windows" : "General" })
        .getAttribute("aria-current"),
    ).toBe("page");
    expect(!!screen.queryByRole("switch", { name: "Allow port forwarding" })).toBe(windows);
  });

  test("the search in Settings and the command menu follow it", async () => {
    const query = "port forwarding";
    const { user } = start(platform);
    act(() => openSettings("general"));
    await screen.findByRole("group", { name: "General" });
    await user.click(pages().getByRole("searchbox", { name: "Search settings" }));
    await user.paste(query);
    expect(!!pages().queryByRole("button", { name: "Windows" })).toBe(windows);
    expect(!!pages().queryByText("No matching settings")).toBe(!windows);
    await user.keyboard("{Escape}{Escape}");
    await waitFor(() => expect(screen.queryByRole("group", { name: "General" })).toBeNull());
    await user.keyboard("{Control>}k{/Control}");
    const palette = within(await screen.findByRole("dialog", { name: "Command palette" }));
    await user.click(palette.getByRole("combobox"));
    await user.paste(query);
    expect(!!palette.queryByRole("group", { name: "Settings" })).toBe(windows);
  });
});

const running = "Keep running in the background";

test("the Linux tray switch follows the desktop, waits for a save and keeps the last working state", async () => {
  let tell!: (state: BackgroundState) => void;
  let fail!: (reply: { ok: false; message: string }) => void;
  const set = vi.fn<NonNullable<Desktop["background"]>["set"]>().mockResolvedValue({ ok: true });
  const desktop = readDesktop({
    platform: "linux",
    background: {
      state: async () => ({ on: false, trayAvailable: true }),
      onChange(listener: typeof tell) {
        tell = listener;
        return () => {};
      },
      set,
      onClosed: () => () => {},
    },
  });
  const { user } = renderApp({ desktop });
  act(() => openSettings("general"));
  const group = within(await screen.findByRole("region", { name: "Your devices" }));
  const toggle = group.getByRole("switch", { name: running });
  await group.findByText(/notifications continue/);
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  await user.click(toggle);
  expect(set).toHaveBeenCalledExactlyOnceWith(true);
  act(() => tell({ on: true, trayAvailable: true }));
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  set.mockReturnValueOnce(
    new Promise((resolve) => {
      fail = resolve;
    }),
  );
  await user.click(toggle);
  expect(set).toHaveBeenLastCalledWith(false);
  expect(toggle.hasAttribute("data-disabled")).toBe(true);
  await act(async () => fail({ ok: false, message: "Could not save the change." }));
  expect(group.getByRole("alert").textContent).toBe("Could not save the change.");
  expect(toggle.hasAttribute("data-disabled")).toBe(false);
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  act(() => tell({ on: true, trayAvailable: false }));
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  expect(toggle.hasAttribute("data-disabled")).toBe(true);
  expect(group.getByText(/no usable system tray.*Closing the window quits/)).toBeTruthy();
});

test("without a Linux tray bridge the switch explains ordinary closing before the first close", async () => {
  const { user } = start("linux");
  act(() => openSettings("general"));
  const toggle = await screen.findByRole("switch", { name: running });
  expect(toggle.hasAttribute("data-disabled")).toBe(true);
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  expect(screen.getByText(/no usable system tray/)).toBeTruthy();
  await user.click(pages().getByRole("searchbox", { name: "Search settings" }));
  await user.paste("tray");
  expect(pages().getByRole("button", { name: "General" })).toBeTruthy();
  for (const term of ["tray", "background", "close window"]) {
    expect(findSettings(term, "linux")).toContainEqual(
      expect.objectContaining({ page: "general", name: running }),
    );
  }
});

test.each(["windows", "macos", undefined] as const)(
  "General omits the Linux tray switch on %s",
  async (platform) => {
    renderApp({ desktop: { platform } });
    act(() => openSettings("general"));
    await screen.findByRole("group", { name: "General" });
    expect(screen.queryByRole("switch", { name: running })).toBeNull();
    expect(findSettings("tray", platform).some((item) => item.page === "general")).toBe(false);
  },
);

test("a single setting can be on fewer systems than its page", () => {
  const on = (query: string, platform?: DesktopPlatform) =>
    findSettings(query, platform).map((item) => item.name);
  const badge = "Count sessions that need you on the app's icon";
  expect(on("badge", "linux")).toEqual([badge]);
  expect(on("badge", "windows")).toEqual([]);
  expect(on("open logs", "windows")).toEqual(["Open logs folder"]);
  expect(on("open logs")).toEqual([]);
  expect(on("check updates")).toEqual([]);
});

test("desktop settings find the local server switch on the computer's page", async () => {
  const { user, source } = renderApp({ desktop: { platform: "linux" } });
  act(() => openSettings("sessions"));
  const toggle = await screen.findByRole("switch", { name: "Find local servers" });
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  await user.click(toggle);
  await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("false"));
  expect(source.getState()!.settings?.allowPortForwardStreams).toBe(true);
  for (const system of ["windows", "linux", "macos"] as const) {
    expect(findSettings("find local servers", system).map(({ page }) => page)).toEqual([
      system === "windows" ? "windows" : "sessions",
    ]);
    expect(
      findSettings("find local servers", system, true, true, {
        discovery: false,
        forwarding: false,
      }),
    ).toEqual([]);
  }
});

test("a remembered setting stays hidden when no connected computer supports discovery", async () => {
  const { source } = start("linux");
  act(() => openSettings("sessions"));
  await screen.findByRole("group", { name: "Sessions" });
  expect(source.getState()!.machines[0]?.settings?.discoverSessionPorts).toBe(true);
  expect(screen.queryByRole("switch", { name: "Find local servers" })).toBeNull();
});

test("the settings of Windows are found by the names people know it by", () => {
  const on = (query: string) => findSettings(query, "windows").map((item) => item.name);
  const all = [
    "Run the server in",
    "Keep running in the background",
    "Uninstall Whaleshark",
    "Allow port forwarding",
  ];
  expect(on("windows")).toEqual(expect.arrayContaining(all));
  expect(on("wsl")).toEqual(all);
  expect(findSettings("wsl", "linux")).toEqual([]);
});

test("a page without systems is everywhere, and one with systems is never in a browser", () => {
  expect(existsOn(undefined, undefined)).toBe(true);
  expect(existsOn(["linux", "macos"], "macos")).toBe(true);
  expect(existsOn(["linux", "macos"], "windows")).toBe(false);
  expect(existsOn(["linux", "macos", "windows"], undefined)).toBe(false);
  expect(categoriesOn(undefined).map((category) => category.title)).toEqual([
    "App",
    "Voice",
    "Workspace",
    "Agents",
    "",
  ]);
});

test("port forwarding keeps the choice of computers, and changes the chosen one only", async () => {
  const desktop: Desktop = { platform: "windows" };
  const workspace = createWorkspace(desktop);
  const { user } = renderApp({ desktop, workspace });
  act(() => openSettings("windows"));
  const dialog = within(await screen.findByRole("group", { name: "Windows" }));
  const group = within(dialog.getByRole("region", { name: "Port forwarding" }));
  const allowed = () =>
    workspace.source
      .getState()!
      .machines.map((machine) => machine.settings?.allowPortForwardStreams);
  await waitFor(() => expect(allowed()[1]).toBe(true));
  expect(group.getByText(/programs on these computers serve/)).toBeTruthy();
  const scope = () => group.getByRole("combobox", { name: "Applies to" });
  expect(scope().textContent).toBe("All connections");
  await user.click(scope());
  await user.click(await screen.findByRole("option", { name: "build-linux" }));
  await waitFor(() => expect(document.activeElement).toBe(scope()));
  expect(group.getByText(/programs on build-linux serve/)).toBeTruthy();
  await user.click(group.getByRole("switch", { name: "Allow port forwarding" }));
  await waitFor(() => expect(allowed().slice(0, 2)).toEqual([true, false]));
});

test.each(["windows", "wsl"] as const)(
  "the server choice keeps %s active through saves and a failed change",
  async (active) => {
    const restart = vi.fn();
    const choose = vi.fn().mockResolvedValue({ ok: true });
    const set = vi.fn().mockResolvedValue({ ok: true });
    const selected = active === "windows" ? "wsl" : "windows";
    const label = (mode: string) => (mode === "windows" ? "Windows" : "Linux in WSL");
    const desktop = readDesktop({
      platform: "windows",
      windowsServer: { active, selected: async () => selected, choose },
      window: {
        restart,
        minimise: vi.fn(),
        toggleMaximise: vi.fn(),
        close: vi.fn(),
        isMaximised: async () => false,
        onMaximisedChange: () => () => {},
      },
      background: {
        state: async () => ({ on: false }),
        onChange: () => () => {},
        onClosed: () => () => {},
        set,
      },
    });
    const { user } = renderApp({ desktop });
    act(() => openSettings("windows"));
    const here = within(await screen.findByRole("region", { name: "This computer" }));
    const choice = (mode: string) => here.getByRole("button", { name: label(mode) });
    const restartButton = () => here.queryByRole("button", { name: "Restart Whaleshark" });
    await waitFor(() => expect(choice(selected).getAttribute("aria-pressed")).toBe("true"));
    expect(here.getByText(`This computer currently uses ${label(active)}.`)).toBeTruthy();
    expect(here.getByText(/own projects, sessions, agents and settings/)).toBeTruthy();
    await user.click(restartButton()!);
    expect(restart).toHaveBeenCalledOnce();
    choose.mockResolvedValueOnce({ ok: false, message: "Check write access." });
    await user.click(choice(active));
    expect((await here.findByRole("alert")).textContent).toBe("Check write access.");
    expect(choice(selected).getAttribute("aria-pressed")).toBe("true");
    await user.click(choice(active));
    expect(choose).toHaveBeenLastCalledWith(active);
    await waitFor(() => expect(restartButton()).toBeNull());
    expect(here.queryByRole("alert")).toBeNull();
    await user.click(choice(selected));
    expect(choose).toHaveBeenLastCalledWith(selected);
    expect(restartButton()).toBeTruthy();
    expect(restart).toHaveBeenCalledOnce();
    await user.click(here.getByRole("switch", { name: running }));
    expect(set).toHaveBeenCalledWith(true);
  },
);

test("the chooser requires the Windows bridge, and Settings can find it by name", async () => {
  const windowsServer = { active: "windows", selected: vi.fn(), choose: vi.fn() };
  for (const platform of [undefined, "macos", "linux"] as const) {
    expect(readDesktop({ platform, windowsServer }).windowsServer).toBeUndefined();
    expect(findSettings("Run the server in", platform)).toEqual([]);
  }
  expect(findSettings("Run the server in", "windows")).toContainEqual(
    expect.objectContaining({ page: "windows", name: "Run the server in" }),
  );
  start("windows");
  act(() => openSettings("windows"));
  await screen.findByRole("group", { name: "Windows" });
  expect(screen.queryByText("Run the server in")).toBeNull();
});
