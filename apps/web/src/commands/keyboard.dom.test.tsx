import { screen, waitFor } from "@testing-library/react";
import { describe, expect, test } from "vite-plus/test";
import { getLayout } from "../layout/layout";
import { getOverlays } from "../shell/overlays";
import { renderApp } from "../test/app";

const palette = "{Control>}k{/Control}";
const settings = "{Control>},{/Control}";
const sidebar = "{Control>}b{/Control}";
const tools = "{Control>}{Alt>}b{/Alt}{/Control}";
const bottom = "{Control>}`{/Control}";

function press(key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", {
    key,
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
    ...init,
  });
  document.activeElement?.dispatchEvent(event);
  return event;
}

describe("shortcuts", () => {
  test("each shortcut runs its command, also from a text field, and is consumed so the browser does not act on it", async () => {
    const { user } = renderApp();
    expect(press("j").defaultPrevented).toBe(false);
    const field = document.createElement("textarea");
    document.body.append(field);
    field.focus();
    await user.keyboard(sidebar);
    expect(getLayout().state.sidebar).toBe(false);
    expect(field.value).toBe("");
    field.remove();
    expect(press("b").defaultPrevented).toBe(true);
    expect(getLayout().state.sidebar).toBe(true);
    await user.keyboard(tools);
    expect(getLayout().state.tools).toBe(true);
    await user.keyboard(bottom);
    expect(getLayout().state.bottom).toBe(true);
    await user.keyboard(settings);
    expect(await screen.findByRole("dialog", { name: "General" })).toBeTruthy();
  });

  test("while the palette is open, shortcuts do nothing but are still consumed, and Ctrl+K closes it", async () => {
    const { user } = renderApp();
    await user.keyboard(palette);
    await screen.findByRole("dialog", { name: "Command palette" });
    expect(press("b").defaultPrevented).toBe(true);
    for (const key of [sidebar, tools, bottom, settings]) await user.keyboard(key);
    expect(getLayout().state).toMatchObject({ sidebar: true, tools: false, bottom: false });
    expect(getOverlays()).toMatchObject({ palette: true, settings: null, addProject: null });
    await user.keyboard(palette);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  test("while the settings window is open, only shortcuts to its pages work", async () => {
    const { user } = renderApp();
    await user.keyboard(settings);
    await screen.findByRole("dialog", { name: "General" });
    for (const key of [sidebar, tools, bottom, palette, settings]) await user.keyboard(key);
    expect(getLayout().state).toMatchObject({ sidebar: true, tools: false, bottom: false });
    expect(getOverlays()).toMatchObject({ palette: false, settings: "general", addProject: null });
    expect(screen.queryByRole("dialog", { name: "Command palette" })).toBeNull();
    await user.keyboard("{Control>}{Shift>}m{/Shift}{/Control}");
    expect(await screen.findByRole("dialog", { name: "Connections" })).toBeTruthy();
    await user.keyboard(settings);
    expect(await screen.findByRole("dialog", { name: "General" })).toBeTruthy();
  });

  test("the Settings and Connections icons open their pages, and Escape returns focus to them", async () => {
    const { user } = renderApp();
    for (const [name, title] of [
      ["Settings", "General"],
      [/^Connections: /, "Connections"],
    ] as const) {
      const icon = screen.getByRole("button", { name });
      await user.click(icon);
      await screen.findByRole("dialog", { name: title });
      expect(screen.queryByRole("menu")).toBeNull();
      await user.keyboard("{Escape}");
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(document.activeElement).toBe(icon);
    }
  });
});
