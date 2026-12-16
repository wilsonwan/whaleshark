import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, test } from "vite-plus/test";
import { commands } from "../commands/registry";
import { renderApp } from "../test/app";
import { setAppearance } from "../theme/appearance";
import { settingsCategories } from "./SettingsWindow";

const root = document.documentElement;

async function openFromPalette(user: ReturnType<typeof renderApp>["user"], query: string) {
  await user.keyboard("{Control>}k{/Control}");
  const palette = await screen.findByRole("dialog", { name: "Command palette" });
  await waitFor(() => expect(document.activeElement).toBe(within(palette).getByRole("combobox")));
  await user.keyboard(`${query}{Enter}`);
}

function pageButton(name: string) {
  const pages = screen.getByRole("navigation", { name: "Settings pages" });
  return within(pages).getByRole("button", { name });
}

describe("settings window", () => {
  test("each page in the side list has its own hidden icon and keeps its name, and headings stay text", async () => {
    const { user } = renderApp();
    await user.keyboard("{Control>},{/Control}");
    const pages = await screen.findByRole("navigation", { name: "Settings pages" });
    const buttons = within(pages).getAllByRole("button");
    expect(buttons.map((button) => button.textContent)).toEqual(
      settingsCategories.flatMap((category) => category.pages.map((page) => page.title)),
    );
    const icons = buttons.map((button) => {
      const icon = button.querySelector("svg");
      expect(icon?.getAttribute("aria-hidden")).toBe("true");
      return icon?.getAttribute("class");
    });
    expect(new Set(icons).size).toBe(buttons.length);
    for (const heading of within(pages).getAllByRole("heading"))
      expect(heading.querySelector("svg")).toBeNull();
    await user.type(within(pages).getByRole("searchbox"), "microphone");
    expect(pageButton("Dictation").querySelector("svg[aria-hidden='true']")).toBeTruthy();
  });

  test("filters settings, opens the first match and clears search with Escape", async () => {
    const { user } = renderApp();
    await user.keyboard("{Control>},{/Control}");
    const search = await screen.findByRole("searchbox", { name: "Search settings" });
    await user.type(search, "keyboard{Enter}");
    expect(await screen.findByRole("dialog", { name: "Keyboard shortcuts" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Workspace" })).toBeNull();
    await user.type(search, "zzz");
    expect(screen.getByText("No matching settings")).toBeTruthy();
    await user.keyboard("{Escape}");
    expect(pageButton("Connections")).toBeTruthy();
  });

  test("the Settings button opens it on General, and Escape closes it and returns focus", async () => {
    const { user } = renderApp();
    const settings = screen.getByRole("button", { name: "Settings" });
    await user.click(settings);
    const dialog = await screen.findByRole("dialog", { name: "General" });
    expect(within(dialog).getByRole("heading", { name: "General" })).toBeTruthy();
    expect(pageButton("General").getAttribute("aria-current")).toBe("page");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(settings);
  });

  test("Ctrl+, opens it on General", async () => {
    const { user } = renderApp();
    await user.keyboard("{Control>},{/Control}");
    expect(await screen.findByRole("dialog", { name: "General" })).toBeTruthy();
  });

  test("the close button closes it", async () => {
    const { user } = renderApp();
    await user.keyboard("{Control>},{/Control}");
    const dialog = await screen.findByRole("dialog", { name: "General" });
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  test("Open keyboard shortcuts opens it on Shortcuts", async () => {
    const { user } = renderApp();
    await openFromPalette(user, "keyboard shortcuts");
    expect(await screen.findByRole("dialog", { name: "Keyboard shortcuts" })).toBeTruthy();
    expect(pageButton("Keyboard shortcuts").getAttribute("aria-current")).toBe("page");
  });

  test("shows the pages under App, Voice, Workspace and Agents, then About alone, with no empty category", async () => {
    const { user } = renderApp();
    await user.keyboard("{Control>},{/Control}");
    const pages = await screen.findByRole("navigation", { name: "Settings pages" });
    expect(
      within(pages)
        .getAllByRole("heading")
        .map((heading) => heading.textContent),
    ).toEqual(["App", "Voice", "Workspace", "Agents"]);
    expect(
      within(pages)
        .getAllByRole("button")
        .map((page) => page.textContent),
    ).toEqual([
      "General",
      "Notifications",
      "Keyboard shortcuts",
      "Dictation",
      "Word list",
      "Read aloud",
      "Voice conversation",
      "Projects",
      "Worktrees",
      "Connections",
      "Agents",
      "Sessions",
      "MCP servers",
      "Agent tools",
      "About",
    ]);
  });

  test.each([
    ["branch prefix", "Worktrees"],
    ["cleanup", "Worktrees"],
    ["version", "About"],
    ["update", "About"],
    ["permission mode", "Sessions"],
    ["trust", "Projects"],
    ["port forwarding", "Connections"],
    ["group sessions", "General"],
    ["microphone", "Dictation"],
  ])("searching %s finds %s", async (query, title) => {
    const { user } = renderApp();
    await user.keyboard("{Control>},{/Control}");
    const pages = await screen.findByRole("navigation", { name: "Settings pages" });
    await user.type(within(pages).getByRole("searchbox", { name: "Search settings" }), query);
    expect(
      within(pages)
        .getAllByRole("button")
        .filter((button) => !button.closest('[aria-label^="Settings on "]'))
        .map((page) => page.textContent),
    ).toEqual([title]);
  });

  test.each([
    ["open worktree settings", "Worktrees"],
    ["open about", "About"],
  ])("%s opens %s", async (command, title) => {
    const { user } = renderApp();
    await openFromPalette(user, command);
    expect(await screen.findByRole("dialog", { name: title })).toBeTruthy();
    expect(pageButton(title).getAttribute("aria-current")).toBe("page");
  });

  test("Open word list opens the personal list", async () => {
    const { user } = renderApp();
    await openFromPalette(user, "open word list");
    expect(await screen.findByRole("dialog", { name: "Word list" })).toBeTruthy();
    expect(pageButton("Word list").getAttribute("aria-current")).toBe("page");
    expect(await screen.findByText("Personal (12 of 500)")).toBeTruthy();
  });

  test("Open dictation settings opens it on Dictation", async () => {
    const { user } = renderApp();
    await openFromPalette(user, "dictation settings");
    const dialog = await screen.findByRole("dialog", { name: "Dictation" });
    expect(pageButton("Dictation").getAttribute("aria-current")).toBe("page");
    expect(within(dialog).getByRole("radiogroup", { name: "Model" })).toBeTruthy();
  });

  test("the page list switches pages", async () => {
    const { user } = renderApp();
    await user.keyboard("{Control>},{/Control}");
    await screen.findByRole("dialog", { name: "General" });
    await user.click(pageButton("Keyboard shortcuts"));
    expect(await screen.findByRole("dialog", { name: "Keyboard shortcuts" })).toBeTruthy();
    expect(pageButton("General").getAttribute("aria-current")).toBeNull();
    await user.click(pageButton("General"));
    expect(await screen.findByRole("dialog", { name: "General" })).toBeTruthy();
  });

  test("always opens on the page asked for", async () => {
    const { user } = renderApp();
    await user.keyboard("{Control>},{/Control}");
    await screen.findByRole("dialog", { name: "General" });
    await user.click(pageButton("Keyboard shortcuts"));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await user.keyboard("{Control>},{/Control}");
    expect(await screen.findByRole("dialog", { name: "General" })).toBeTruthy();
  });

  test("the Shortcuts page lists every command with a shortcut, with its key hint", async () => {
    const { user } = renderApp();
    await openFromPalette(user, "keyboard shortcuts");
    const dialog = await screen.findByRole("dialog", { name: "Keyboard shortcuts" });
    const group = within(dialog).getByRole("region", { name: "Keyboard shortcuts" });
    const withShortcut = commands.filter((command) => command.shortcut);
    expect(withShortcut.length).toBeGreaterThan(0);
    const hints = [...group.querySelectorAll("kbd")].map((hint) => hint.textContent);
    expect(hints).toEqual(withShortcut.map((command) => command.shortcut));
    for (const command of withShortcut) {
      let row: HTMLElement | null = within(group).getByText(command.title);
      while (row && !row.querySelector("kbd")) row = row.parentElement;
      expect(row?.querySelector("kbd")?.textContent).toBe(command.shortcut);
    }
  });
});

describe("General page", () => {
  test("the colour mode control changes the mode on the document root", async () => {
    const { user } = renderApp();
    await user.keyboard("{Control>},{/Control}");
    const dialog = await screen.findByRole("dialog", { name: "General" });
    const mode = within(dialog).getByRole("group", { name: "Colour mode" });
    await user.click(within(mode).getByRole("button", { name: "Dark" }));
    expect(root.dataset.mode).toBe("dark");
    await user.click(within(mode).getByRole("button", { name: "Light" }));
    expect(root.dataset.mode).toBe("light");
  });

  test("the font control changes the font preset on the document root", async () => {
    const { user } = renderApp();
    await user.keyboard("{Control>},{/Control}");
    const dialog = await screen.findByRole("dialog", { name: "General" });
    await user.click(within(dialog).getByRole("combobox", { name: "Font" }));
    await user.click(await screen.findByRole("option", { name: "Inter and JetBrains Mono" }));
    expect(root.dataset.font).toBe("inter");
  });

  test("the UI scale control changes the scale on the document root", async () => {
    const { user } = renderApp();
    await user.keyboard("{Control>},{/Control}");
    const dialog = await screen.findByRole("dialog", { name: "General" });
    const scale = within(dialog).getByRole("combobox", { name: "UI scale" });
    expect(scale.textContent).toContain("Default (100%)");
    await user.click(scale);
    for (const label of ["Compact (92%)", "Default (100%)", "Comfortable (108%)"]) {
      expect(await screen.findByRole("option", { name: label })).toBeTruthy();
    }
    await user.click(screen.getByRole("option", { name: "Compact (92%)" }));
    expect(root.dataset.scale).toBe("compact");
  });

  test("shows a mode changed elsewhere at once", async () => {
    const { user } = renderApp();
    await user.keyboard("{Control>},{/Control}");
    const dialog = await screen.findByRole("dialog", { name: "General" });
    const mode = within(dialog).getByRole("group", { name: "Colour mode" });
    const pressed = (name: string) =>
      within(mode).getByRole("button", { name }).getAttribute("aria-pressed");
    expect(pressed("System")).toBe("true");
    act(() => setAppearance({ mode: "dark" }));
    expect(pressed("Dark")).toBe("true");
    expect(pressed("System")).toBe("false");
  });
});
