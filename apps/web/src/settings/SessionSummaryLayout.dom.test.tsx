import { act, fireEvent, screen, within } from "@testing-library/react";
import { expect, test } from "vite-plus/test";
import { readSavedSetting, resetSavedSettings, writeSavedSetting } from "../saved-settings";
import { closeSettings, openSettings } from "../shell/overlays";
import { createMockSource, renderApp } from "../test/app";
import { openSession } from "../test/git";
import { project, session } from "../test/sessions";
import { findSettings } from "./search";

async function start() {
  const source = createMockSource({ projects: [project("p1")], sessions: [session("s1")] });
  const app = renderApp({ source });
  await openSession("s1");
  return app;
}

function look() {
  act(() => openSettings("general"));
  return within(screen.getByRole("region", { name: "Look" })).getByRole("button", {
    name: "Session summary",
  });
}

const card = () => screen.getByRole("complementary", { name: "Session summary" });
const item = (name: string) => screen.getByRole("menuitemcheckbox", { name });
const reset = () => screen.getByRole("menuitem", { name: "Restore defaults" });

test("Look and the card share checked items, including unavailable ones", async () => {
  const { user } = await start();
  expect(findSettings("session summary", "linux")).toContainEqual(
    expect.objectContaining({ page: "general", name: "Session summary" }),
  );
  const button = look();
  expect(button.textContent).toBe("11 of 16");
  await user.click(button);
  await screen.findByRole("menu");
  expect(screen.getAllByRole("menuitemcheckbox")).toHaveLength(16);
  expect(reset().hasAttribute("data-disabled")).toBe(true);
  await user.click(item("Computer"));
  await user.click(item("Usage limits"));
  await user.click(item("Running servers"));
  expect(button.textContent).toBe("10 of 16");
  expect(item("Usage limits").getAttribute("aria-checked")).toBe("true");
  await user.keyboard("{Escape}");
  act(() => closeSettings());
  expect(card().textContent).not.toContain("This server");
  fireEvent.contextMenu(card());
  expect(item("Computer").getAttribute("aria-checked")).toBe("false");
  await user.click(item("Computer"));
  expect(card().textContent).toContain("This server");
  await user.click(item("To-do list"));
  await user.keyboard("{Escape}");
  const again = look();
  expect(again.textContent).toBe("12 of 16");
  await user.click(again);
  await screen.findByRole("menu");
  expect(item("To-do list").getAttribute("aria-checked")).toBe("true");
  await user.click(reset());
  expect(again.textContent).toBe("11 of 16");
  expect(reset().hasAttribute("data-disabled")).toBe(true);
});

test("order alone enables restore and lasts through reopening", async () => {
  const { user, unmount } = await start();
  within(card()).getByRole("button", { name: "Move Open in Files" }).focus();
  await user.keyboard(" {ArrowUp}{ArrowUp} ");
  const first = () => card().querySelector("[data-summary-row]")?.getAttribute("data-summary-row");
  expect(first()).toBe("files");
  unmount();
  resetSavedSettings();
  const reopened = await start();
  expect(first()).toBe("files");
  await reopened.user.click(look());
  await screen.findByRole("menu");
  expect(reset().hasAttribute("data-disabled")).toBe(false);
  await reopened.user.click(reset());
  await reopened.user.keyboard("{Escape}");
  act(() => closeSettings());
  expect(first()).toBe("computer");
});

test("ordinary edits preserve future entries and changes from another window redraw the card", async () => {
  const more = { id: "newer", shown: false };
  const initial = readSavedSetting("session.summaryLayout");
  const future = { id: "future", rows: [more] };
  writeSavedSetting("session.summaryLayout", [
    future,
    ...initial.map((section) => ({ ...section, rows: [more, ...section.rows] })),
  ]);
  const { user } = await start();
  fireEvent.contextMenu(card());
  expect(screen.getAllByRole("menuitemcheckbox")).toHaveLength(16);
  await user.click(item("Computer"));
  await user.keyboard("{Escape}");
  expect(card().textContent).not.toContain("This server");
  const edited = readSavedSetting("session.summaryLayout");
  expect(edited[0]).toEqual(future);
  expect(edited[1]!.rows[0]).toEqual(more);
  const key = "whaleshark.session.summaryLayout";
  localStorage.setItem(key, JSON.stringify({ value: initial }));
  act(() => {
    window.dispatchEvent(new StorageEvent("storage", { key }));
  });
  expect(card().textContent).toContain("This server");
});
