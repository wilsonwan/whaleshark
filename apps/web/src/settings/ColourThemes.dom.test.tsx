import { act, render, screen, within, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vite-plus/test";
import { readSavedSetting } from "../saved-settings";
import { customThemes, initAppearance } from "../theme";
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
  await click("Cancel");
  expect(screen.getByRole("button", { name: "Sand copy" })).toBeTruthy();
  await click("Delete");
  await click("Delete theme");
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
  await click("Delete theme");
  expect(screen.getByLabelText<HTMLInputElement>("Border").value).toBe("#123456");
  await click("Save theme");
  await click("Edit");
  await click("Delete");
  await click("Delete theme");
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

test.each(["changed", "deleted"])(
  "saving after another window %s the theme keeps the draft as a copy",
  async (change) => {
    initAppearance();
    render(<ColourThemes />);
    const user = userEvent.setup();
    const click = (name: string) => user.click(screen.getByRole("button", { name }));
    await user.click(screen.getAllByRole("button", { name: "Make your own" })[0]!);
    fireEvent.change(screen.getByLabelText("Theme name"), { target: { value: "Ocean" } });
    await click("Save theme");
    await click("Edit");
    fireEvent.change(screen.getByLabelText("Theme name"), { target: { value: "Ocean " } });
    const id = readSavedSetting("theme.light");
    const original = customThemes().get(id)!;
    const key = "whaleshark.setting.colourTheme/" + id;
    const value = change === "changed" ? { ...original, accent: "#123456" } : null;
    const stored = JSON.stringify({ value });
    localStorage.setItem(key, stored);
    act(() => {
      window.dispatchEvent(new StorageEvent("storage", { key, newValue: stored }));
    });
    fireEvent.change(screen.getByLabelText("Border"), { target: { value: "#654321" } });
    await click("Save theme");
    expect(localStorage.getItem(key)).toBe(stored);
    expect(screen.getByRole("alert").textContent).toContain(change);
    expect(screen.getByLabelText<HTMLInputElement>("Border").value).toBe("#654321");
    await click("Save theme");
    const copy = readSavedSetting("theme.light");
    expect(copy).not.toBe(id);
    expect(customThemes().get(copy)?.name).toBe(change === "changed" ? "Ocean copy" : "Ocean");
    expect(customThemes().get(copy)).toMatchObject({ accent: original.accent, border: "#654321" });
    expect(localStorage.getItem(key)).toBe(stored);
  },
);
