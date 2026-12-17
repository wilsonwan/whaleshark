import { act, fireEvent, screen, within } from "@testing-library/react";
import { expect, test } from "vite-plus/test";
import { openSession, showGitTab, startGit } from "../test/git";
import { session } from "../test/sessions";
import {
  arrangementFor,
  closeToolTab,
  moveToolTab,
  resetToolTabs,
  setToolsWidthFor,
  tabForKey,
  toolTabs,
} from "./tool-tabs";
import { showToolsTab } from "./tools-tab";

const tabs = () =>
  within(screen.getByRole("tablist", { name: "Tool tabs" }))
    .getAllByRole("tab")
    .map((tab) => tab.textContent);
const selected = () =>
  screen.getAllByRole("tab").find((tab) => tab.getAttribute("aria-selected") === "true")
    ?.textContent;

async function start() {
  const app = startGit();
  await showGitTab();
  await openSession("s1");
  return app;
}

async function setWidth(width: number) {
  await act(async () => {
    window.innerWidth = width;
    window.dispatchEvent(new Event("resize"));
  });
}

test("a tab closes, comes back from + with its letter or from a command, and each session keeps its own tabs", async () => {
  const { user } = await start();
  await user.click(screen.getByRole("tab", { name: "Changes" }));
  await user.click(screen.getByRole("button", { name: "Close Changes" }));
  expect(tabs()).not.toContain("Changes");
  await openSession("s2");
  expect(tabs()).toContain("Changes");
  await openSession("s1");
  expect(tabs()).not.toContain("Changes");
  await user.click(screen.getByRole("button", { name: "Open a tab" }));
  await screen.findByRole("menuitem", { name: /Changes/ });
  await user.keyboard("c");
  expect(tabs().at(-1)).toBe("Changes");
  expect(selected()).toBe("Changes");
  await user.click(screen.getByRole("tab", { name: "Files" }));
  await user.click(screen.getByRole("button", { name: "Close Files" }));
  await act(async () => showToolsTab("files"));
  expect(tabs()).toContain("Files");
  expect(selected()).toBe("Files");
});

test("with every tab closed the pane lists them, keeps them closed when it comes back, and a letter opens one", async () => {
  const { user } = await start();
  for (const name of [
    "Git",
    "Changes",
    "Pull request",
    "Details",
    "Files",
    "Browser",
    "Subagents",
  ]) {
    await user.click(screen.getByRole("tab", { name }));
    await user.click(screen.getByRole("button", { name: "Close " + name }));
  }
  await user.keyboard("{Control>}{Alt>}b{/Alt}{/Control}");
  await user.keyboard("{Control>}{Alt>}b{/Alt}{/Control}");
  await openSession("s2");
  await openSession("s1");
  const list = screen.getByRole("group", { name: "Open a tab" });
  within(list)
    .getByRole("button", { name: /Details/ })
    .focus();
  await user.keyboard("p");
  expect(tabs()).toEqual(["Pull request"]);
});

test("each session keeps the pane's width, and Make wide hides the conversation until the same button or Esc", async () => {
  const { user } = await start();
  const tools = () => screen.getByRole("complementary", { name: "Tools" });
  screen.getByRole("separator", { name: "Resize tools pane" }).focus();
  await user.keyboard("{ArrowLeft}");
  const widened = tools().style.width;
  expect(widened).not.toBe("680px");
  await openSession("s2");
  screen.getByRole("separator", { name: "Resize tools pane" }).focus();
  await user.keyboard("{ArrowRight}{ArrowRight}");
  await openSession("s1");
  expect(tools().style.width).toBe(widened);
  const main = () => screen.getByRole("main", { hidden: true });
  await user.click(screen.getByRole("button", { name: "Make wide" }));
  expect(main().hasAttribute("inert")).toBe(true);
  await user.click(screen.getByRole("button", { name: "Show the conversation" }));
  expect(main().hasAttribute("inert")).toBe(false);
  await user.click(screen.getByRole("button", { name: "Make wide" }));
  await user.keyboard("{Escape}");
  expect(main().hasAttribute("inert")).toBe(false);
});

test("Git and Pull request are greyed out with the reason where there is no repository", async () => {
  startGit({
    repositories: { s1: null as never, s2: null as never },
    sessions: [session("s1"), session("s2")],
  });
  await showGitTab();
  await openSession("s1");
  const git = await screen.findByRole("tab", { name: "Git" });
  await act(async () => {});
  expect(git.getAttribute("title")).toBe("No Git repository in this project");
  expect(screen.getByRole("tab", { name: "Pull request" }).hasAttribute("data-disabled")).toBe(
    true,
  );
});

test("in a narrow window the pane lies over the conversation: Escape closes a menu first, then the pane, and focus returns to its button", async () => {
  const { user } = await start();
  const width = window.innerWidth;
  await setWidth(900);
  const pane = () => screen.queryByRole("complementary", { name: "Tools" });
  expect(
    pane()!.parentElement!.contains(screen.getByRole("separator", { name: "Resize tools pane" })),
  ).toBe(true);
  await user.click(screen.getByRole("tab", { name: "Changes" }));
  await user.click(screen.getByRole("button", { name: "Close Changes" }));
  await user.click(screen.getByRole("button", { name: "Open a tab" }));
  await screen.findByRole("menu");
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("menu")).toBeNull();
  expect(pane()).toBeTruthy();
  await user.keyboard("{Escape}");
  expect(pane()).toBeNull();
  const toggle = () => screen.getByRole("button", { name: "Tools pane" });
  toggle().focus();
  await user.keyboard("{Enter}");
  expect(document.activeElement?.getAttribute("role")).toBe("tab");
  expect(pane()!.contains(document.activeElement)).toBe(true);
  await user.keyboard("{Escape}");
  expect(pane()).toBeNull();
  expect(document.activeElement).toBe(toggle());
  await user.keyboard("{Enter}");
  await act(async () => fireEvent.click(document.querySelector<HTMLElement>("[data-scrim]")!));
  expect(pane()).toBeNull();
  expect(document.querySelector("[data-scrim]")).toBeNull();
  expect(document.activeElement).toBe(toggle());
  await setWidth(width);
});

test("a tab moves to the place of another, either way", () => {
  moveToolTab("a", "files", "changes");
  expect(arrangementFor("a").open.slice(0, 3)).toEqual(["git", "files", "changes"]);
  moveToolTab("a", "git", "changes");
  expect(arrangementFor("a").open.slice(0, 3)).toEqual(["files", "changes", "git"]);
});

test("the arrangement and width survive a restart, and bad storage reads as the default", () => {
  closeToolTab("a", "browser");
  setToolsWidthFor("a", 512.4);
  resetToolTabs();
  expect(arrangementFor("a")).toEqual({
    open: toolTabs.filter((tab) => tab !== "browser"),
    width: 512,
  });
  localStorage.setItem("whaleshark.toolTabs", "{not json");
  resetToolTabs();
  expect(arrangementFor("a").open).toEqual(toolTabs);
  localStorage.setItem(
    "whaleshark.toolTabs",
    JSON.stringify({ a: { open: ["git", "nope", "git"] } }),
  );
  resetToolTabs();
  expect(arrangementFor("a").open).toEqual(["git"]);
});

test("each tab has its own letter", () => {
  expect(tabForKey("p")).toBe("pull-request");
  expect(tabForKey("D")).toBe("details");
  expect(tabForKey("x")).toBeUndefined();
  expect(new Set(toolTabs.map((tab) => tabForKey(tab[0]!))).size).toBe(toolTabs.length);
});
