import { beforeEach, expect, test } from "vite-plus/test";
import {
  arrangementFor,
  closeToolTab,
  moveToolTab,
  openToolTab,
  resetToolTabs,
  setToolsWidthFor,
  tabForKey,
  toolTabs,
} from "./tool-tabs";

beforeEach(() => {
  localStorage.clear();
  resetToolTabs();
});

test("every tab is open until one is closed, and a reopened tab goes last", () => {
  expect(arrangementFor("a").open).toEqual(toolTabs);
  closeToolTab("a", "git");
  expect(arrangementFor("a").open[0]).toBe("changes");
  openToolTab("a", "git");
  expect(arrangementFor("a").open.at(-1)).toBe("git");
  expect(arrangementFor("b").open).toEqual(toolTabs);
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
