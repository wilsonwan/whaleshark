import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { setWindowSize } from "../test/app";
import { initLayout } from "./layout";
import {
  changeProjectPane,
  changeProjectPaneShare,
  keptProjectPanes,
  projectPaneOf,
  projectPaneShare,
  projectPaneShareKey,
  projectPanesKey,
  resetProjectPanes,
  toggleFolded,
  toggleOpened,
} from "./project-panes";

const project = "local/friends";
const initial = { open: true, tab: "threads", added: [], folded: [] };
const stored = () => JSON.parse(localStorage.getItem(projectPanesKey)!) as Record<string, unknown>;
const store = (entries: unknown) => localStorage.setItem(projectPanesKey, JSON.stringify(entries));

beforeEach(() => {
  setWindowSize(1400, 900, false);
  initLayout();
});
afterEach(() => vi.restoreAllMocks());

test.each(["{", "[]", "7", "null", '{"local/friends":3}'])(
  "text that cannot be read counts as nothing: %s",
  (text) => {
    localStorage.setItem(projectPanesKey, text);
    expect(projectPaneOf(project)).toEqual(initial);
    changeProjectPane(project, { open: false });
    expect(stored()[project]).toEqual({ open: false });
  },
);

test("each field that cannot be read counts as missing for itself", () => {
  store({
    [project]: { open: "no", tab: "rules", added: ["decisions", 7], folded: "idle" },
    other: { open: false, tab: 4, added: {}, folded: ["idle", null, 7, ["review"]] },
  });
  expect(projectPaneOf(project)).toEqual({ ...initial, tab: "rules", added: ["decisions"] });
  expect(projectPaneOf("other")).toEqual({ ...initial, open: false, folded: ["idle"] });
});

test("only what was chosen is stored, beside what a later version keeps", () => {
  store({ [project]: { tab: "rules", side: "left" } });
  changeProjectPane(project, { open: false });
  expect(stored()).toEqual({ [project]: { tab: "rules", side: "left", open: false } });
});

test("a folded group is stored beside the other choices, and is folded again by a new window", () => {
  store({ [project]: { tab: "rules", added: ["decisions"] } });
  toggleFolded(project, "idle");
  toggleFolded(project, "today");
  expect(stored()).toEqual({
    [project]: { tab: "rules", added: ["decisions"], folded: ["idle", "today"] },
  });
  resetProjectPanes();
  expect(projectPaneOf(project).folded).toEqual(["idle", "today"]);
  expect(projectPaneOf("other/friends").folded).toEqual([]);
});

test("a group that this version does not know stays folded while another is folded and opened", () => {
  store({ [project]: { folded: ["later", "idle"] } });
  toggleFolded(project, "review");
  toggleFolded(project, "idle");
  expect(stored()[project]).toEqual({ folded: ["later", "review"] });
  toggleFolded(project, "review");
  expect(stored()[project]).toEqual({ folded: ["later"] });
});

test("a group that is opened only until the restart is not stored", () => {
  toggleOpened(project, "resolved");
  expect(localStorage.getItem(projectPanesKey)).toBeNull();
});

test("the projects that were changed last are kept", () => {
  store(
    Object.fromEntries(
      Array.from({ length: keptProjectPanes }, (_, index) => [`local/${index}`, { open: false }]),
    ),
  );
  changeProjectPane("local/0", { tab: "rules" });
  changeProjectPane(project, { open: false });
  const names = Object.keys(stored());
  expect(names).toHaveLength(keptProjectPanes);
  expect(names).not.toContain("local/1");
  expect(names.slice(-2)).toEqual(["local/0", project]);
});

test("two windows with different projects do not undo each other, and do not follow each other", () => {
  changeProjectPane(project, { open: false });
  store({ ...stored(), "local/other": { tab: "rules" }, [project]: { open: true, tab: "rules" } });
  changeProjectPane(project, { added: ["decisions"] });
  expect(stored()).toEqual({
    "local/other": { tab: "rules" },
    [project]: { open: true, tab: "rules", added: ["decisions"] },
  });
  expect(projectPaneOf(project)).toEqual({ ...initial, open: false, added: ["decisions"] });
});

test("while storage refuses, a choice holds for as long as the window is open", () => {
  const refuses = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("Full", "QuotaExceededError");
  });
  changeProjectPane(project, { open: false });
  changeProjectPane("local/other", { tab: "rules" });
  changeProjectPaneShare(0.7);
  expect(projectPaneOf(project).open).toBe(false);
  expect(projectPaneShare()).toBe(0.7);
  expect(localStorage.getItem(projectPanesKey)).toBeNull();
  refuses.mockRestore();
  changeProjectPane(project, { tab: "rules" });
  expect(stored()).toEqual({
    "local/other": { tab: "rules" },
    [project]: { open: false, tab: "rules" },
  });
});

test("a width that is still dragged is shown and not stored", () => {
  changeProjectPaneShare(0.7, false);
  expect(projectPaneShare()).toBe(0.7);
  expect(localStorage.getItem(projectPaneShareKey)).toBeNull();
  resetProjectPanes();
  expect(projectPaneShare()).toBe(0.4);
});

test("a chosen width is stored once for the device, and not with a project", () => {
  changeProjectPaneShare(0.7);
  expect(localStorage.getItem(projectPanesKey)).toBeNull();
  resetProjectPanes();
  expect(projectPaneShare()).toBe(0.7);
});

test.each(["{", "null", '"0.5"', "0", "1", "1.5", "[0.5]"])(
  "a width that cannot be read counts as missing: %s",
  (text) => {
    localStorage.setItem(projectPaneShareKey, text);
    expect(projectPaneShare()).toBe(0.4);
  },
);

test("a closed pane forgets its thread when the app ends, and an open one keeps it", () => {
  changeProjectPane(project, { open: false, thread: "laptop" });
  changeProjectPane("other", { thread: "laptop" });
  expect(projectPaneOf(project).thread).toBe("laptop");
  resetProjectPanes();
  expect(projectPaneOf(project)).toEqual({ ...initial, open: false });
  expect(projectPaneOf("other")).toEqual({ ...initial, thread: "laptop" });
  changeProjectPane(project, { open: true });
  resetProjectPanes();
  expect(projectPaneOf(project)).toEqual(initial);
});

test("a thread of a wrong type counts as missing, and only that", () => {
  store({ [project]: { open: true, tab: "rules", thread: 7 } });
  expect(projectPaneOf(project)).toEqual({ ...initial, tab: "rules" });
});
