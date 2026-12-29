import { writeSavedSetting } from "../saved-settings/store";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { renderApp } from "../test/app";
import { closeHelp } from "./dialogs";

beforeEach(() => localStorage.clear());
afterEach(() => {
  vi.unstubAllGlobals();
  act(() => closeHelp());
});

const button = (name: string | RegExp) => screen.getByRole("button", { name });

test("Ctrl+/ opens the shortcuts sheet from anywhere, its search finds the terminal and the keys of an open file, and Esc closes it; a plain browser's help menu opens the documentation and has no logs folder", async () => {
  const opened = vi.fn();
  vi.stubGlobal("open", opened);
  const { user } = renderApp();
  act(() => {
    fireEvent.keyDown(document.body, { key: "/", code: "Slash", ctrlKey: true });
  });
  const sheet = await screen.findByRole("dialog", { name: "Keyboard shortcuts" });
  await user.type(within(sheet).getByRole("searchbox", { name: "Search shortcuts" }), "terminal");
  const found = within(sheet).getByRole("region", { name: "Terminal" });
  expect(within(found).getByText("New terminal")).toBeTruthy();
  expect(within(sheet).queryByText("Go back")).toBeNull();
  expect(within(sheet).getByRole("button", { name: "All shortcuts in Settings" })).toBeTruthy();
  await user.clear(within(sheet).getByRole("searchbox"));
  await user.type(within(sheet).getByRole("searchbox"), "last line");
  const inAFile = within(sheet).getByRole("region", { name: "In an open file" });
  expect(within(inAFile).getByText("Last line")).toBeTruthy();
  expect(within(inAFile).queryByText("First line")).toBeNull();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await user.click(await screen.findByRole("button", { name: /^Help/ }));
  await screen.findByRole("menuitem", { name: "Getting started" });
  expect(screen.queryByRole("menuitem", { name: "Open logs folder" })).toBeNull();
  await user.click(screen.getByRole("menuitem", { name: "Documentation" }));
  expect(opened.mock.lastCall![0]).toBe(
    "https://github.com/wilsonwan/whaleshark/blob/main/docs/README.md",
  );
});

test("after an update the help icon has a dot and What's new is marked New until it is opened", async () => {
  writeSavedSetting("shown.notes", "1.0.0");
  const { user } = renderApp({ desktop: { app: { version: "1.1.0" } } });
  await user.click(button("Help, new release notes"));
  const item = await screen.findByRole("menuitem", { name: /What's new/ });
  expect(item.textContent).toBe("What's newNew");
  expect(within(item).getByText("New").closest(".bg-working-soft")).toBeTruthy();
  await user.click(item);
  const dialog = await screen.findByRole("dialog", { name: "What's new in 1.1.0" });
  expect(within(dialog).getByRole("button", { name: "Open the release page" })).toBeTruthy();
  await user.keyboard("{Escape}");
  expect(await screen.findByRole("button", { name: "Help" })).toBeTruthy();
});

test("a report opens a filled-in new issue only when Open on GitHub is chosen", async () => {
  const opened = vi.fn();
  vi.stubGlobal("open", opened);
  const { user } = renderApp({ desktop: { app: { version: "1.2.3" }, platform: "linux" } });
  await user.click(button("Help"));
  await user.click(await screen.findByRole("menuitem", { name: "Report a problem…" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Report a problem" }));
  await user.click(dialog.getByRole("button", { name: "Open on GitHub" }));
  expect(dialog.getByRole("alert").textContent).toBe("Say what happened.");
  await user.type(dialog.getByLabelText("What happened"), "The list froze");
  await user.click(dialog.getByRole("button", { name: "Show details" }));
  const details = dialog.getByLabelText("Details to include").textContent!;
  expect(details).toContain("App: 1.2.3");
  expect(details).toContain("System: Linux");
  expect(details).toMatch(/- connection 1: /);
  expect(opened).not.toHaveBeenCalled();
  await user.click(dialog.getByRole("button", { name: "Open on GitHub" }));
  expect(opened).toHaveBeenCalledOnce();
  const url = new URL(opened.mock.lastCall![0] as string);
  expect(url.origin + url.pathname).toBe("https://github.com/wilsonwan/whaleshark/issues/new");
  expect(url.searchParams.get("title")).toBe("The list froze");
  expect(url.searchParams.get("body")).toContain(details);
});

test("a report typed so far is still there when it is opened again, until it is copied or opened on GitHub", async () => {
  const { user } = renderApp();
  const reopen = async () => {
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await user.click(button(/^Help/));
    await user.click(await screen.findByRole("menuitem", { name: "Report a problem…" }));
    await screen.findByRole("dialog", { name: "Report a problem" });
  };
  const typed = () =>
    [/^What happened/, /^What you expected/].map(
      (label) => screen.getByLabelText<HTMLTextAreaElement>(label).value,
    );
  await reopen();
  await user.type(screen.getByLabelText("What happened"), "The list froze");
  await user.type(screen.getByLabelText(/^What you expected/), "It moves");
  await reopen();
  expect(typed()).toEqual(["The list froze", "It moves"]);
  await user.click(button("Copy report"));
  await screen.findByText("The report is on the clipboard.");
  expect(typed()).toEqual(["The list froze", "It moves"]);
  await reopen();
  expect(typed()).toEqual(["", ""]);
});

test("on a first install the help icon has no dot, and the help menu opens the logs folder, showing About with the reason when it fails", async () => {
  const open = vi.fn().mockResolvedValueOnce("").mockResolvedValueOnce("No such folder");
  const { user } = renderApp({ desktop: { app: { version: "1.2.3" }, logs: { open } } });
  await user.click(await screen.findByRole("button", { name: "Help" }));
  await user.click(await screen.findByRole("menuitem", { name: "Open logs folder" }));
  expect(open).toHaveBeenCalledOnce();
  expect(screen.queryByRole("group", { name: "About" })).toBeNull();
  await user.click(await screen.findByRole("button", { name: /^Help/ }));
  await user.click(await screen.findByRole("menuitem", { name: "Open logs folder" }));
  const about = await screen.findByRole("group", { name: "About" });
  await waitFor(() =>
    expect(
      about.querySelector('[data-setting-name="Open logs folder"]')?.hasAttribute("data-found"),
    ).toBe(true),
  );
  expect(within(about).getByText("No such folder")).toBeTruthy();
});

test("the sheet shows both keys of a command, and either finds it", async () => {
  writeSavedSetting("keyboard.shortcuts", { "git.pull": "Alt+J", "git.pull/2": "Alt+K" });
  const { user } = renderApp();
  await user.keyboard("{Control>}/{/Control}");
  const sheet = within(await screen.findByRole("dialog", { name: "Keyboard shortcuts" }));
  const git = () => sheet.queryByRole("region", { name: "Git" })?.textContent;
  expect(git()).toBe("GitPullAltJAltK");
  const search = sheet.getByRole("searchbox", { name: "Search shortcuts" });
  for (const keys of ["alt+j", "alt+k"]) {
    await user.clear(search);
    await user.type(search, keys);
    expect(sheet.getAllByRole("region")).toHaveLength(1);
    expect(git()).toBe("GitPullAltJAltK");
  }
});

test.each([
  ["Show keyboard shortcuts", "Keyboard shortcuts", "searchbox"],
  ["What's new", "What's new", "dialog"],
  ["Report a problem", "Report a problem", "textbox"],
])(
  "“%s” in the search opens a dialog with the focus, which goes back",
  async (words, title, role) => {
    const { user } = renderApp();
    const message = await screen.findByRole("textbox", { name: "Message" });
    await user.click(message);
    await user.keyboard("{Control>}k{/Control}");
    const search = await screen.findByRole("combobox");
    await waitFor(() => expect(document.activeElement).toBe(search));
    await user.paste(words);
    await user.keyboard("{Enter}");
    const dialog = await screen.findByRole("dialog", { name: title });
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    await waitFor(() => expect(screen.queryByRole("combobox")).toBeNull());
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(document.activeElement!.matches(`[role=${role}],input,textarea`)).toBe(true);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(message));
  },
);
