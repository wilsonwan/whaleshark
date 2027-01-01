import { act, render, screen, within, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vite-plus/test";
import { currentView, fakeDesktopWindow, getHistory, openSettings } from "../test/app";
import { openSession, startGit } from "../test/git";
import { readSavedSetting, writeSavedSetting } from "../saved-settings";
import { customThemes, initAppearance } from "../theme";
import { ThemeEditorHost } from "./ThemeEditor";
import { ColourThemes } from "./ColourThemes";

test("a preview applies immediately and can be copied, corrected, renamed and deleted", async () => {
  initAppearance();
  render(
    <ThemeEditorHost>
      <ColourThemes />
    </ThemeEditorHost>,
  );
  const user = userEvent.setup();
  const click = (name: string) => user.click(screen.getByRole("button", { name }));
  await click("Paper");
  expect(document.documentElement.style.getPropertyValue("--bg-window")).toContain("#f4ebda");
  await user.click(screen.getAllByRole("button", { name: "Make your own" })[0]!);
  expect(screen.getByLabelText<HTMLInputElement>("Surface").value).toBe("#fff9ed");
  fireEvent.change(screen.getByLabelText("Text"), { target: { value: "#fff9ed" } });
  expect(screen.getByRole("status").textContent).toMatch(/adjusted.*Text #/);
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
  render(
    <ThemeEditorHost>
      <ColourThemes />
    </ThemeEditorHost>,
  );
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
  render(
    <ThemeEditorHost>
      <ColourThemes />
    </ThemeEditorHost>,
  );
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
    render(
      <ThemeEditorHost>
        <ColourThemes />
      </ThemeEditorHost>,
    );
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

const panel = () => within(screen.getByRole("region", { name: "Theme editor" }));
const press = (name: string) => fireEvent.click(panel().getByRole("button", { name }));
const set = (name: string, value: string) =>
  fireEvent.change(panel().getByLabelText(name), { target: { value } });
const property = (token: string) => document.documentElement.style.getPropertyValue(token);
const escape = () => fireEvent.keyDown(document, { key: "Escape" });

function make() {
  initAppearance();
  render(
    <ThemeEditorHost>
      <ColourThemes />
    </ThemeEditorHost>,
  );
  fireEvent.click(screen.getAllByText("Make your own")[0]!);
}

test("inspect the open session without activating it, navigate and save its highlight", async () => {
  const { user } = startGit();
  await openSession("s1");
  act(() => openSettings("general"));
  const general = await screen.findByRole("group", { name: "General" });
  await user.click(within(general).getAllByText("Make your own")[0]!);
  set("Filter colours", "border");
  press("Collapse theme editor");
  await user.click(within(general).getByRole("button", { name: "Close" }));
  const current = document.querySelector<HTMLElement>('[data-row-id="s1"]')!;
  const other = document.querySelector<HTMLElement>('[data-row-id="s2"]')!;
  const clicked = vi.fn();
  current.addEventListener("click", clicked);
  press("Inspect");
  fireEvent.pointerMove(current);
  expect(screen.getByText(/Sidebar selection · Esc cancels/)).toBeTruthy();
  await user.click(current);
  expect(clicked).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(panel().getByLabelText("Sidebar selection"));
  const background = property("--bg-window");
  const initial = property("--bg-window-chosen");
  set("Sidebar selection", "#d0c4ee");
  expect(property("--bg-window-chosen")).not.toBe(initial);
  expect(property("--bg-window")).toBe(background);
  expect(customThemes().size).toBe(0);
  press("Inspect");
  await user.click(other);
  expect(currentView(getHistory())).toMatchObject({ kind: "session", id: "s1" });
  press("Collapse theme editor");
  await user.click(other);
  expect(currentView(getHistory())).toMatchObject({ kind: "session", id: "s2" });
  press("Restore theme editor");
  expect(panel().getByLabelText("Sidebar selection")).toHaveProperty("value", "#d0c4ee");
  press("Save theme");
  expect(customThemes().get(readSavedSetting("theme.light"))?.selection).toBe("#d0c4ee");
  expect(readSavedSetting("theme")).toBe("system");
});

test("the picker, incomplete hex, filtering and view changes keep the last valid preview", () => {
  make();
  set("Border", "#2398ab");
  press("Simple");
  expect(panel().queryByLabelText("Border")).toBeNull();
  press("Advanced");
  expect(panel().getByLabelText("Border")).toHaveProperty("value", "#2398ab");
  set("Filter colours", "Acc");
  expect(panel().queryByLabelText("Border")).toBeNull();
  set("Accent", "#aa1122");
  const preview = property("--accent");
  set("Accent", "#ab");
  expect(property("--accent")).toBe(preview);
  expect(panel().getByRole("alert").textContent).toContain("hexadecimal");
  expect(panel().getByText("Save theme").closest("button")!.disabled).toBe(true);
  press("Pick Accent");
  set("Hue", "120");
  set("Saturation", "100");
  set("Brightness", "40");
  expect(panel().getByLabelText("Accent")).toHaveProperty("value", "#006600");
  expect(panel().getByText(/RGB 0, 102, 0/)).toBeTruthy();
  escape();
  expect(panel().queryByLabelText("Hue")).toBeNull();
  press("Inspect");
  escape();
  expect(document.documentElement.dataset.inspectTheme).toBeUndefined();
  press("Save theme");
  expect(customThemes().get(readSavedSetting("theme.light"))).toMatchObject({
    accent: "#006600",
    border: "#2398ab",
  });
});

test("simple background edits derive the surface and border and keep an explicit selection", () => {
  make();
  set("Sidebar selection", "#d0c4ee");
  const surface = property("--bg-sheet");
  const border = property("--border-subtle");
  press("Simple");
  set("Background", "#edf1fb");
  expect(property("--bg-sheet")).not.toBe(surface);
  expect(property("--border-subtle")).not.toBe(border);
  press("Advanced");
  expect(panel().getByLabelText("Sidebar selection")).toHaveProperty("value", "#d0c4ee");
  press("Save theme");
  const saved = customThemes().get(readSavedSetting("theme.light"))!;
  expect(saved.background).toBe("#edf1fb");
  expect(saved.selection).toBe("#d0c4ee");
});

test("close, replacement and unloading protect edits and discard restores the latest choice", () => {
  make();
  set("Theme name", "First");
  press("Close theme editor");
  fireEvent.click(screen.getByText("Keep editing"));
  const unload = new Event("beforeunload", { cancelable: true });
  expect(window.dispatchEvent(unload)).toBe(false);
  fireEvent.click(screen.getAllByText("Make your own")[1]!);
  fireEvent.click(screen.getByText("Save changes"));
  expect(customThemes().get(readSavedSetting("theme.light"))?.name).toBe("First");
  expect(panel().getByRole("button", { name: "Dark" }).getAttribute("aria-pressed")).toBe("true");
  set("Theme name", "Second");
  act(() => {
    writeSavedSetting("theme", "light");
    writeSavedSetting("theme.light", "Paper");
  });
  expect(document.documentElement.dataset.mode).toBe("dark");
  press("Cancel");
  fireEvent.click(screen.getByText("Discard"));
  expect(document.documentElement.dataset.mode).toBe("light");
  expect(property("--bg-window")).toContain("#f4ebda");
  expect(customThemes().size).toBe(1);
  expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(true);
});

test("accent uses follow roles, count each element once and update through zero", async () => {
  make();
  const sample = document.createElement("section");
  document.body.append(sample);
  try {
    const first = document.createElement("button");
    const second = document.createElement("span");
    const equal = document.createElement("span");
    first.className = "bg-accent-soft border border-accent";
    second.textContent = "Read more";
    second.style.color = "var(--accent)";
    equal.className = "text-error";
    for (const element of [first, second, equal]) {
      element.getBoundingClientRect = () => new DOMRect(10, 20, 30, 40);
      sample.append(element);
    }
    press("Accent");
    expect(screen.getByText(/Accent · 2 places/)).toBeTruthy();
    first.remove();
    expect(await screen.findByText(/Accent · 1 place/)).toBeTruthy();
    second.hidden = true;
    expect(await screen.findByText(/Accent · 0 places/)).toBeTruthy();
    press("Accent");
    expect(screen.queryByText(/Esc clears/)).toBeNull();
    press("Accent");
    escape();
    expect(screen.queryByText(/Esc clears/)).toBeNull();
    press("Inspect");
    fireEvent.click(equal);
    expect(screen.getByText(/No editable colour/)).toBeTruthy();
    escape();
  } finally {
    sample.remove();
  }
});

test("an imported theme, its copy and automatic selection keep the terminal palette", async () => {
  initAppearance();
  const { container } = render(
    <ThemeEditorHost>
      <ColourThemes />
    </ThemeEditorHost>,
  );
  const source = JSON.stringify({
    name: "Estuary",
    selection: "#e0cbcb",
    colors: {
      "editor.background": "#ffffff",
      "editor.foreground": "#333333",
      "terminal.ansiRed": "#cc0000",
    },
  });
  const file = { name: "estuary.json", text: async () => source };
  fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [file] } });
  await screen.findByRole("region", { name: "Theme editor" });
  expect(panel().getByLabelText("Theme name")).toHaveProperty("value", "Estuary");
  press("Save theme");
  const id = readSavedSetting("theme.light");
  const original = customThemes().get(id)!;
  expect(original.terminal?.[1]).toBe("#cc0000");
  expect(original.selection).toBe("#e0cbcb");
  fireEvent.click(screen.getByText("Copy"));
  expect(panel().getByLabelText("Sidebar selection")).toHaveProperty("value", original.selection);
  expect(panel().getByLabelText("Theme name")).toHaveProperty("value", "Estuary copy");
  press("Use automatic selection colour");
  press("Save theme");
  const copy = customThemes().get(readSavedSetting("theme.light"))!;
  expect(copy.selection).toBeUndefined();
  expect(copy.terminal).toEqual(original.terminal);
  expect(customThemes().get(id)).toEqual(original);
  fireEvent.click(screen.getByText("Edit"));
  press("Dark");
  press("Save theme");
  expect(readSavedSetting("theme.light")).not.toBe(id);
  expect(customThemes().get(readSavedSetting("theme.light"))).toEqual(copy);
  expect(customThemes().get(readSavedSetting("theme.dark"))).toMatchObject({
    name: "Estuary copy copy",
    scheme: "dark",
  });
});

test("trying another scheme and returning keeps the original name and any explicit rename", () => {
  make();
  press("Save theme");
  const id = readSavedSetting("theme.light");
  fireEvent.click(screen.getByText("Edit"));
  press("Dark");
  press("Light");
  press("Save theme");
  expect(readSavedSetting("theme.light")).toBe(id);
  expect(customThemes().get(id)?.name).toBe("Original copy");
  fireEvent.click(screen.getByText("Edit"));
  press("Dark");
  set("Theme name", "Harbour");
  press("Light");
  press("Save theme");
  expect(customThemes().get(id)?.name).toBe("Harbour");
  expect(customThemes().size).toBe(1);
});

test("a dirty desktop editor holds a window close and restart until resolved", () => {
  const desktop = { ...fakeDesktopWindow().window, cancelClose: vi.fn() };
  const guard = { current: null as (() => boolean) | null };
  render(
    <ThemeEditorHost desktop={desktop} guard={guard}>
      <ColourThemes />
    </ThemeEditorHost>,
  );
  fireEvent.click(screen.getAllByText("Make your own")[1]!);
  expect(guard.current?.()).toBe(true);
  set("Theme name", "Ink");
  press("Collapse theme editor");
  act(() => {
    expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(false);
  });
  expect(desktop.cancelClose).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByText("Keep editing"));
  act(() => {
    expect(guard.current?.()).toBe(false);
  });
  fireEvent.click(screen.getByText("Save changes"));
  expect(customThemes().get(readSavedSetting("theme.dark"))?.name).toBe("Ink");
  expect(guard.current).toBeNull();
});

test("the header moves the bounded panel and resizing keeps the opposite corner fixed", () => {
  make();
  const editor = screen.getByRole("region", { name: "Theme editor" });
  const header = within(editor).getByText("Theme editor").closest("header")!;
  const corner = within(editor).getByTitle("Resize theme editor");
  const move = (target: HTMLElement, clientX: number, clientY: number) => {
    const capture = vi.fn();
    target.setPointerCapture = capture;
    fireEvent.pointerDown(target, { button: 0, pointerId: 7, clientX: 0, clientY: 0 });
    expect(capture).toHaveBeenCalledWith(7);
    fireEvent.pointerMove(target, { pointerId: 7, clientX, clientY });
    fireEvent.pointerUp(target, { pointerId: 7 });
  };
  const { style } = editor;
  expect(style.width).toBe("416px");
  expect(style.left).toBe(window.innerWidth - 432 + "px");
  move(corner, 42, 23);
  expect(style.width).toBe("374px");
  expect(parseInt(style.top) + parseInt(style.height)).toBe(window.innerHeight - 16);
  move(header, -window.innerWidth, -window.innerHeight);
  expect(style.top).toBe("0px");
  expect(header.closest(".no-drag")).toBe(editor);
  expect(style.left).toBe("0px");
  move(header, window.innerWidth, window.innerHeight);
  expect(parseInt(style.top) + parseInt(style.height)).toBe(window.innerHeight);
  expect(parseInt(style.left) + parseInt(style.width)).toBe(window.innerWidth);
});
