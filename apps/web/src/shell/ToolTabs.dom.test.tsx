import { act, fireEvent, screen, within } from "@testing-library/react";
import { expect, test } from "vite-plus/test";
import { openSession, showGitTab, startGit } from "../test/git";
import { session } from "../test/sessions";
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

test("a tab closes, comes back from + with its letter, and each session keeps its own tabs", async () => {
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
});

test("with every tab closed the pane lists them, and a letter opens one", async () => {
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
  const list = screen.getByRole("group", { name: "Open a tab" });
  within(list)
    .getByRole("button", { name: /Details/ })
    .focus();
  await user.keyboard("p");
  expect(tabs()).toEqual(["Pull request"]);
});

test("a command that shows a closed tab opens it again", async () => {
  const { user } = await start();
  await user.click(screen.getByRole("tab", { name: "Files" }));
  await user.click(screen.getByRole("button", { name: "Close Files" }));
  await act(async () => showToolsTab("files"));
  expect(tabs()).toContain("Files");
  expect(selected()).toBe("Files");
});

test("Make wide hides the conversation until the same button or Esc", async () => {
  const { user } = await start();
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

test("each session keeps the pane's width", async () => {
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
});

test("in a window narrower than 1000 pixels the pane lies over the conversation", async () => {
  await start();
  const width = window.innerWidth;
  const holder = () => screen.getByRole("complementary", { name: "Tools" }).parentElement!;
  expect(holder().className).not.toContain("absolute");
  await act(async () => {
    window.innerWidth = 900;
    window.dispatchEvent(new Event("resize"));
  });
  expect(holder().className).toContain("absolute");
  expect(holder().contains(screen.getByRole("separator", { name: "Resize tools pane" }))).toBe(
    true,
  );
  const scrim = document.querySelector<HTMLElement>("[data-scrim]")!;
  expect(scrim).toBeTruthy();
  await act(async () => fireEvent.click(scrim));
  expect(screen.queryByRole("complementary", { name: "Tools" })).toBeNull();
  expect(document.querySelector("[data-scrim]")).toBeNull();
  await act(async () => {
    window.innerWidth = width;
    window.dispatchEvent(new Event("resize"));
  });
});

test("closing every tab leaves them closed when the pane comes back", async () => {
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
  expect(screen.getByRole("group", { name: "Open a tab" })).toBeTruthy();
});

test("in a narrow window opening the pane moves focus into it, and Escape or the dimmed page returns it to its button", async () => {
  const { user } = await start();
  const width = window.innerWidth;
  await act(async () => {
    window.innerWidth = 900;
    window.dispatchEvent(new Event("resize"));
  });
  const toggle = () => screen.getByRole("button", { name: "Tools pane" });
  toggle().focus();
  await user.keyboard("{Enter}");
  expect(screen.queryByRole("complementary", { name: "Tools" })).toBeNull();
  expect(document.activeElement).toBe(toggle());
  await user.keyboard("{Enter}");
  const pane = screen.getByRole("complementary", { name: "Tools" });
  expect(document.activeElement?.getAttribute("role")).toBe("tab");
  expect(pane.contains(document.activeElement)).toBe(true);
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("complementary", { name: "Tools" })).toBeNull();
  expect(document.activeElement).toBe(toggle());
  await user.keyboard("{Enter}");
  await act(async () => fireEvent.click(document.querySelector<HTMLElement>("[data-scrim]")!));
  expect(screen.queryByRole("complementary", { name: "Tools" })).toBeNull();
  expect(document.activeElement).toBe(toggle());
  await act(async () => {
    window.innerWidth = width;
    window.dispatchEvent(new Event("resize"));
  });
});

test("in a narrow window Escape closes a menu open in the pane before the pane", async () => {
  const { user } = await start();
  const width = window.innerWidth;
  await act(async () => {
    window.innerWidth = 900;
    window.dispatchEvent(new Event("resize"));
  });
  const pane = () => screen.queryByRole("complementary", { name: "Tools" });
  expect(pane()).toBeTruthy();
  await user.click(screen.getByRole("tab", { name: "Changes" }));
  await user.click(screen.getByRole("button", { name: "Close Changes" }));
  await user.click(screen.getByRole("button", { name: "Open a tab" }));
  await screen.findByRole("menu");
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("menu")).toBeNull();
  expect(pane()).toBeTruthy();
  await user.keyboard("{Escape}");
  expect(pane()).toBeNull();
  await act(async () => {
    window.innerWidth = width;
    window.dispatchEvent(new Event("resize"));
  });
});
