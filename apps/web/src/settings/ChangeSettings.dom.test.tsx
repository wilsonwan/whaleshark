import { act, screen, within } from "@testing-library/react";
import { expect, test } from "vite-plus/test";
import { readSavedSetting, writeSavedSetting } from "../saved-settings";
import { openSettings } from "../shell";
import { initAppearance } from "../theme";
import { renderApp } from "../test/app";

function openGeneral() {
  initAppearance();
  const app = renderApp();
  act(() => openSettings("general"));
  const group = within(screen.getByRole("region", { name: "Changes" }));
  const pressed = (name: string) =>
    group.getByRole("button", { name }).getAttribute("aria-pressed") === "true";
  const choose = (name: string) => app.user.click(group.getByRole("button", { name }));
  return { ...app, group, pressed, choose };
}

test("the colours of changes are chosen in Settings and shown at once in a sample that is not read aloud", async () => {
  const { group, pressed, choose } = openGeneral();
  expect(group.getAllByRole("group").map((control) => control.children.length)).toEqual([2, 3]);
  expect(pressed("Red and green")).toBe(true);
  await choose("Blue and orange");
  expect(readSavedSetting("changes.colours")).toBe("blue-orange");
  expect(document.documentElement.style.getPropertyValue("--diff-add-bg")).toContain("#ecf4ff");

  const sample = document.querySelector("[data-change-sample]")!;
  expect(sample.getAttribute("aria-hidden")).toBe("true");
  expect(sample.textContent).toContain("+12−3");
  for (const colour of ["diff-add", "diff-add-word", "diff-del", "diff-del-word"])
    expect(sample.querySelectorAll(`.bg-${colour}`)).toHaveLength(1);
  expect([...sample.querySelectorAll(".text-diff-add-fg")].map((e) => e.textContent)).toEqual([
    "+12",
    "+",
  ]);
});

test("how files start is chosen in Settings, which says what Automatic does here", async () => {
  const { group, pressed, choose } = openGeneral();
  expect(pressed("Automatic")).toBe(true);
  group.getByText(/Automatic opens files in Changes and folds those in pull requests\./);
  group.getByText(/Files you marked as read stay folded\./);
  await choose("Folded");
  expect(readSavedSetting("changes.start")).toBe("folded");
  act(() => writeSavedSetting("changes.start", "open"));
  expect(pressed("Open")).toBe(true);
});

test.each([
  ["colour blind", "Added and removed lines"],
  ["diff", "Added and removed lines"],
  ["diff", "How files start"],
  ["folded", "How files start"],
])("%s finds %s in the search of Settings", async (words, name) => {
  const { user } = openGeneral();
  await user.type(screen.getByRole("searchbox", { name: "Search settings" }), words);
  await screen.findByRole("button", { name: new RegExp(name) });
});
