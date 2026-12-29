import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { setWindowSize } from "../test/app";
import { initLayout } from "./layout";
import {
  changeProjectPane,
  keptProjectPanes,
  projectPaneOf,
  projectPanesKey,
  resetProjectPanes,
} from "./project-panes";

const project = "local/friends";
const initial = { open: true, share: 0.4, tab: "threads", added: [] };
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
    [project]: { open: "no", share: 1.5, tab: "rules", added: ["decisions", 7] },
    other: { open: false, share: 0, tab: 4, added: {} },
  });
  expect(projectPaneOf(project)).toEqual({ ...initial, tab: "rules", added: ["decisions"] });
  expect(projectPaneOf("other")).toEqual({ ...initial, open: false });
});

test("only what was chosen is stored, beside what a later version keeps", () => {
  store({ [project]: { tab: "rules", side: "left" } });
  changeProjectPane(project, { share: 0.5 });
  expect(stored()).toEqual({ [project]: { tab: "rules", side: "left", share: 0.5 } });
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
  changeProjectPane(project, { share: 0.5 });
  expect(stored()).toEqual({
    "local/other": { tab: "rules" },
    [project]: { open: true, tab: "rules", share: 0.5 },
  });
  expect(projectPaneOf(project)).toEqual({ ...initial, open: false, share: 0.5 });
});

test("while storage refuses, a choice holds for as long as the window is open", () => {
  const refuses = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("Full", "QuotaExceededError");
  });
  changeProjectPane(project, { open: false });
  changeProjectPane("local/other", { tab: "rules" });
  expect(projectPaneOf(project).open).toBe(false);
  expect(localStorage.getItem(projectPanesKey)).toBeNull();
  refuses.mockRestore();
  changeProjectPane(project, { share: 0.5 });
  expect(stored()).toEqual({
    "local/other": { tab: "rules" },
    [project]: { open: false, share: 0.5 },
  });
});

test("a width that is still dragged is shown and not stored", () => {
  changeProjectPane(project, { share: 0.7 }, { persist: false });
  expect(projectPaneOf(project).share).toBe(0.7);
  expect(localStorage.getItem(projectPanesKey)).toBeNull();
  resetProjectPanes();
  expect(projectPaneOf(project).share).toBe(0.4);
});
