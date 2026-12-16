import { act, fireEvent, screen, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vite-plus/test";
import {
  blockViewChange,
  currentView,
  dropMissingViews,
  getHistory,
  goBack,
  showView,
} from "../history/history";
import { createMockSource } from "../sessions/mock";
import { ok } from "../sessions/project-actions";
import { renderApp } from "../test/app";
import { project, session } from "../test/sessions";
import { createMockForgeSource } from "./mock-source";
import { showEverythingInForge, actionButton } from "../test/forge";

beforeEach(showEverythingInForge);

const view = {
  kind: "forge",
  project: "p1",
  machine: "local",
  tab: "pullRequests",
  item: "100",
} as const;
const shown = () => currentView(getHistory());
const warning = () => screen.queryByRole("dialog", { name: "Leave with pending review comments?" });
async function press(name: string, role = "button") {
  await act(async () => {
    fireEvent.click(
      role === "button" ? actionButton(document.body, name) : screen.getByRole(role, { name }),
    );
  });
}
async function staged() {
  const source = createMockSource({ projects: [project("p1")], sessions: [session("s")] });
  const forge = createMockForgeSource("p1");
  source.forge = () => forge;
  renderApp({ source });
  await act(async () => showView({ kind: "session", id: "s" }));
  await act(async () => showView(view));
  await press("Files", "tab");
  await press("README.md");
  await press("Select new line 1");
  await press("Comment on selected lines");
  fireEvent.change(screen.getByLabelText("Line comment"), { target: { value: "keep this line" } });
  await press("Start a review");
  return forge;
}
test("Back still asks about pending lines after a later setup guard is removed", async () => {
  await staged();
  const setup = vi.fn();
  const remove = blockViewChange(setup);
  try {
    await act(async () => goBack());
    expect(setup).toHaveBeenCalledOnce();
    expect(warning()).toBeNull();
    expect(shown()).toEqual(view);
  } finally {
    remove();
  }
  await act(async () => goBack());
  expect(warning()).toBeTruthy();
  await press("Stay");
  expect(shown()).toEqual(view);
  expect(screen.getByLabelText<HTMLTextAreaElement>("Pending comment 1").value).toBe(
    "keep this line",
  );
});
test.each(["Back", "Show list"])(
  "Leave resumes %s against history pruned while the warning is open",
  async (action) => {
    await staged();
    if (action === "Back") await act(async () => goBack());
    else await press("Show list");
    expect(warning()).toBeTruthy();
    await act(async () => dropMissingViews(() => false));
    await press("Leave");
    expect(warning()).toBeNull();
    expect(shown()).toEqual(
      action === "Back"
        ? { kind: "new" }
        : { kind: "forge", tab: "pullRequests", project: "p1", machine: "local" },
    );
    expect(getHistory().views).not.toContainEqual({ kind: "session", id: "s" });
  },
);
test("switching login leaves another person's pending comments out of the warning", async () => {
  const forge = await staged();
  vi.spyOn(forge, "account").mockResolvedValueOnce(ok({ state: "signed-in", login: "beck" }));
  await press("Refresh");
  expect(screen.getByText(/example\/p1 · @beck/)).toBeTruthy();
  await press("Show list");
  expect(warning()).toBeNull();
  expect(shown()).not.toHaveProperty("item");
  await act(async () => goBack());
  await press("Show list");
  expect(warning()).toBeTruthy();
});
test.each(["repository", "item", "tab", "list"])(
  "pending lines do not block leaving a different %s",
  async (mode) => {
    const forge = await staged();
    await press("Show list");
    await press("Leave");
    if (mode === "repository") {
      const other = createMockForgeSource("other");
      vi.spyOn(forge, "pullRequest").mockImplementation(other.pullRequest);
    }
    if (mode !== "list")
      await act(async () =>
        showView({
          ...view,
          tab: mode === "tab" ? "issues" : "pullRequests",
          item: mode === "item" ? "101" : mode === "tab" ? "1" : "100",
        }),
      );
    if (mode === "repository") expect(screen.getByText(/example\/other · @ada/)).toBeTruthy();
    await act(async () => showView({ kind: "new" }));
    expect(warning()).toBeNull();
    expect(shown()).toEqual({ kind: "new" });
  },
);
test("a review with no pending line comments never asks before leaving", async () => {
  await staged();
  await press("Discard comment 1");
  const actions = within(screen.getByRole("region", { name: "Forge actions" }));
  fireEvent.change(actions.getByLabelText("Review body"), { target: { value: "review only" } });
  await press("Show list");
  expect(warning()).toBeNull();
  expect(shown()).not.toHaveProperty("item");
});
