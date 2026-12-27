import { render, screen, within, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vite-plus/test";
import { readSavedSetting } from "../saved-settings";
import { initAppearance } from "../theme";
import { ColourThemes } from "./ColourThemes";

test("a preview applies immediately and can be copied, corrected, renamed and deleted", async () => {
  initAppearance();
  render(<ColourThemes />);
  const user = userEvent.setup();
  const click = (name: string) => user.click(screen.getByRole("button", { name }));
  await click("Paper");
  expect(document.documentElement.style.getPropertyValue("--bg-window")).toContain("#f4ebda");
  await user.click(screen.getAllByRole("button", { name: "Make your own" })[0]!);
  expect(screen.getByLabelText<HTMLInputElement>("Surface").value).toBe("#fff9ed");
  fireEvent.change(screen.getByLabelText("Text"), { target: { value: "#fff9ed" } });
  expect(screen.getByRole("status").textContent).toContain("adjusted");
  await click("Save theme");
  await click("Edit");
  fireEvent.change(screen.getByLabelText("Theme name"), { target: { value: "Sand" } });
  await click("Save theme");
  await click("Copy");
  await click("Save theme");
  expect(screen.getByRole("button", { name: "Sand copy" }).getAttribute("aria-pressed")).toBe(
    "true",
  );
  await click("Delete");
  const group = within(screen.getByRole("group", { name: "Light theme" }));
  expect(group.getByRole("button", { name: "Sand" })).toBeTruthy();
  expect(readSavedSetting("theme.light")).toBe("Original");
});

test("deleting a theme keeps unrelated edits and closes its own editor", async () => {
  render(<ColourThemes />);
  const user = userEvent.setup();
  const click = (name: string) => user.click(screen.getByRole("button", { name }));
  await user.click(screen.getAllByRole("button", { name: "Make your own" })[1]!);
  await click("Save theme");
  await click("Make your own");
  fireEvent.change(screen.getByLabelText("Border"), { target: { value: "#123456" } });
  await click("Delete");
  expect(screen.getByLabelText<HTMLInputElement>("Border").value).toBe("#123456");
  await click("Save theme");
  await click("Edit");
  await click("Delete");
  expect(screen.queryByLabelText("Theme name")).toBeNull();
});

test("saving a theme works on HTTP without randomUUID", async ({ onTestFinished }) => {
  vi.stubGlobal("crypto", { getRandomValues: crypto.getRandomValues.bind(crypto) });
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  render(<ColourThemes />);
  const user = userEvent.setup();
  await user.click(screen.getAllByRole("button", { name: "Make your own" })[0]!);
  await user.click(screen.getByRole("button", { name: "Save theme" }));
  expect(screen.getByRole("button", { name: "Original copy" }).getAttribute("aria-pressed")).toBe(
    "true",
  );
});
