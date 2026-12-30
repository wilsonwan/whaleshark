import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, test } from "vite-plus/test";
import type { Desktop, DesktopPlatform } from "../desktop";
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
  const all = ["Keep running in the background", "Uninstall Whaleshark", "Allow port forwarding"];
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
