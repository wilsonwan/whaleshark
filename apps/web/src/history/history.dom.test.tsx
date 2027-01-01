import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, test, vi } from "vite-plus/test";
import { openPlaceKey } from "../sessions";
import { createMockSource } from "../sessions/mock";
import { newSessionView, renderApp } from "../test/app";
import { blockViewChange } from "./history";
import { minute, project, session } from "../test/sessions";

function start() {
  const now = Date.now();
  const source = createMockSource({
    projects: [project("p1", "whaleshark")],
    sessions: [
      session("a", { title: "Alpha", lastActivity: now }),
      session("b", { title: "Beta", lastActivity: now - minute }),
      session("c", { title: "Gamma", lastActivity: now - 2 * minute }),
    ],
  });
  return { ...renderApp({ source }), source };
}

const row = (title: string) => screen.getByRole("button", { name: new RegExp(`^${title},`) });
const main = () => screen.getByRole("main", { name: "Main" });
const sidebar = () => screen.queryByRole("complementary", { name: "Sidebar" });
const back = () => screen.getByRole("button", { name: "Go back" });
const forward = () => screen.getByRole("button", { name: "Go forward" });
const disabled = (button: HTMLElement) => button.getAttribute("aria-disabled") === "true";

function shown() {
  if (newSessionView()) return null;
  return main().querySelector("[data-page-title]")?.textContent ?? null;
}

describe("back and forward", () => {
  test("Escape returns focus to the session message field", async () => {
    const { user } = start();
    await user.click(row("Alpha"));
    const message = () => screen.getByRole("textbox", { name: /message/i });
    await user.click(message());
    await user.keyboard("{Control>},{/Control}");
    await screen.findByRole("group", { name: "General" });
    await user.keyboard("{Escape}");
    await waitFor(() => expect(document.activeElement).toBe(message()));
  });

  test("Escape clears the word filter before leaving settings", async () => {
    const { user } = start();
    await user.keyboard("{Control>},{/Control}");
    await user.click(await screen.findByRole("button", { name: "Dictation and voice" }));
    await user.click(within(main()).getByRole("button", { name: /^Word list/ }));
    const words = await screen.findByPlaceholderText("Search 12 words");
    await user.type(words, "partly{Escape}");
    expect(screen.getByRole("searchbox", { name: "Search words" })).toHaveProperty("value", "");
    await user.keyboard("{Escape}");
    expect(newSessionView()).toBeTruthy();
  });

  test("a direct shortcut in another desktop window waits for permission to leave the current view", async () => {
    const { user } = renderApp({ desktop: { instance: { kind: "other", label: "dev-1" } } });
    const ask = vi.fn<(proceed: () => void) => void>();
    const remove = blockViewChange(ask);
    try {
      await user.keyboard("{Control>}{Shift>}m{/Shift}{/Control}");
      expect(newSessionView()).toBeTruthy();
      expect(screen.queryByRole("navigation", { name: "Settings pages" })).toBeNull();
      act(() => ask.mock.calls[0]![0]());
      expect(within(main()).getByRole("group", { name: "Connections" })).toBeTruthy();
    } finally {
      remove();
    }
  });

  test("settings is one stop with the sidebar, draft and scroll position intact", async () => {
    const { user } = start();
    await user.click(row("Alpha"));
    const stored = sessionStorage.getItem(openPlaceKey);
    const settings = () => screen.getByRole("button", { name: "Settings" });
    await user.click(settings());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(sessionStorage.getItem(openPlaceKey)).toBe(stored);
    const pages = within(main()).getByRole("navigation", { name: "Settings pages" });
    await user.click(within(pages).getByRole("button", { name: "Dictation and voice" }));
    await user.click(within(main()).getByRole("button", { name: /^Word list/ }));
    const words = await screen.findByPlaceholderText("Search 12 words");
    await user.type(words, "partly");
    const scroller = main().querySelector(".overflow-y-auto.flex-1")!;
    scroller.scrollTop = 123;
    await user.click(row("Beta"));
    expect(shown()).toBe("Beta");
    expect(screen.queryByRole("searchbox", { name: "Search words" })).toBeNull();
    await user.click(back());
    expect(screen.getByRole("searchbox", { name: "Search words" })).toHaveProperty(
      "value",
      "partly",
    );
    expect(main().querySelector(".overflow-y-auto.flex-1")?.scrollTop).toBe(123);
    await user.click(back());
    expect(shown()).toBe("Alpha");
    await user.click(settings());
    expect(screen.getByRole("searchbox", { name: "Search words" })).toHaveProperty(
      "value",
      "partly",
    );
    expect(main().querySelector(".overflow-y-auto.flex-1")?.scrollTop).toBe(123);
    await user.click(within(main()).getByRole("button", { name: "Back to Dictation and voice" }));
    expect(within(main()).getByRole("group", { name: "Dictation and voice" })).toBeTruthy();
  });

  test("opening views adds them, the buttons move through them without adding, and opening a view after going back drops the views ahead", async () => {
    const { user } = start();
    const length = window.history.length;
    const push = vi.spyOn(window.history, "pushState");
    expect(within(sidebar()!).getByRole("button", { name: "Go back" })).toBe(back());
    expect(disabled(back())).toBe(true);
    expect(disabled(forward())).toBe(true);
    await user.click(row("Alpha"));
    await user.click(row("Alpha"));
    await user.click(row("Beta"));
    expect(disabled(back())).toBe(false);
    await user.click(back());
    expect(shown()).toBe("Alpha");
    expect(disabled(forward())).toBe(false);
    await user.click(back());
    expect(shown()).toBeNull();
    expect(disabled(back())).toBe(true);
    await user.click(forward());
    await user.click(forward());
    expect(shown()).toBe("Beta");
    expect(disabled(forward())).toBe(true);
    await user.click(back());
    await user.click(row("Gamma"));
    expect(disabled(forward())).toBe(true);
    await user.click(back());
    expect(shown()).toBe("Alpha");
    expect(push).not.toHaveBeenCalled();
    expect(window.history.length).toBe(length);
  });

  test("Alt+Left and Alt+Right, and the mouse's back and forward buttons anywhere in the window, go back and forward", async () => {
    const { user } = start();
    await user.click(row("Alpha"));
    await user.click(row("Beta"));
    await user.keyboard("{Alt>}{ArrowLeft}{/Alt}");
    expect(shown()).toBe("Alpha");
    await user.keyboard("{Alt>}{ArrowRight}{/Alt}");
    expect(shown()).toBe("Beta");
    const down = fireEvent.mouseDown(main(), { button: 3 });
    fireEvent.mouseUp(main(), { button: 3 });
    expect(down).toBe(false);
    expect(shown()).toBe("Alpha");
    fireEvent.mouseDown(sidebar()!, { button: 4 });
    fireEvent.mouseUp(sidebar()!, { button: 4 });
    expect(shown()).toBe("Beta");
  });

  test.each(["dialog", "alertdialog"])("history waits for a %s to start closing", async (role) => {
    const { user } = start();
    await user.click(row("Alpha"));
    await user.click(row("Beta"));
    await user.click(back());
    const dialog = document.createElement("div");
    dialog.setAttribute("role", role);
    main().append(dialog);
    for (const key of ["ArrowLeft", "ArrowRight"]) {
      expect(fireEvent.keyDown(dialog, { key, altKey: true })).toBe(false);
      expect(shown()).toBe("Alpha");
    }
    for (const button of [3, 4]) {
      expect(fireEvent.mouseUp(dialog, { button })).toBe(false);
      expect(shown()).toBe("Alpha");
    }
    dialog.setAttribute("data-ending-style", "");
    fireEvent.mouseUp(dialog, { button: 4 });
    expect(shown()).toBe("Beta");
    await user.keyboard("{Alt>}{ArrowLeft}{/Alt}");
    expect(shown()).toBe("Alpha");
  });

  test("the palette blocks history, and the palette offers Go back", async () => {
    const { user } = start();
    await user.click(row("Alpha"));
    await user.keyboard("{Control>}k{/Control}");
    await screen.findByRole("dialog", { name: "Command palette" });
    await user.keyboard("{Alt>}{ArrowLeft}{/Alt}");
    fireEvent.mouseUp(document.body, { button: 3 });
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(shown()).toBe("Alpha");
    await user.keyboard("{Control>},{/Control}");
    await screen.findByRole("group", { name: "General" });
    await user.keyboard("{Alt>}{ArrowLeft}{/Alt}");
    expect(shown()).toBe("Alpha");
    fireEvent.mouseUp(document.body, { button: 4 });
    expect(shown()).toBe("Settings");
    await user.keyboard("{Escape}");
    expect(shown()).toBe("Alpha");
    await user.keyboard("{Control>}k{/Control}");
    await screen.findByRole("dialog", { name: "Command palette" });
    await user.keyboard("go back{Enter}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(shown()).toBeNull();
  });

  test("with the sidebar hidden, the buttons sit in the centre top bar and work", async () => {
    const { user } = start();
    await user.click(row("Alpha"));
    await user.keyboard("{Control>}b{/Control}");
    expect(sidebar()).toBeNull();
    const centreBack = within(main()).getByRole("button", { name: "Go back" });
    const toggle = within(main()).getByRole("button", { name: "Sidebar" });
    expect(
      toggle.compareDocumentPosition(centreBack) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(shown()).toBe("Alpha");
    await user.click(centreBack);
    expect(shown()).toBeNull();
  });

  test("the views of a removed session are skipped, the open one gives way to New session, and with every other view gone both buttons are disabled", async () => {
    const { user, source } = start();
    await user.click(row("Alpha"));
    await user.click(row("Beta"));
    await user.click(row("Gamma"));
    await user.click(back());
    act(() => source.remove({ sessions: ["b"] }));
    expect(shown()).toBeNull();
    await user.click(back());
    expect(shown()).toBe("Alpha");
    await user.click(forward());
    await user.click(forward());
    expect(shown()).toBe("Gamma");
    act(() => source.remove({ sessions: ["a", "c"] }));
    expect(shown()).toBeNull();
    expect(disabled(back())).toBe(true);
    expect(disabled(forward())).toBe(true);
  });

  test("an archived session the source holds stays in the history, and the source keeps it", async () => {
    const now = Date.now();
    const source = createMockSource({
      projects: [project("p1", "whaleshark")],
      sessions: [
        session("a", { title: "Alpha", lastActivity: now }),
        session("x", { title: "Shelved", archivedAt: now - minute, lastActivity: now - minute }),
      ],
    });
    const retain = vi.spyOn(source, "retain");
    const { user } = renderApp({ source });
    expect(retain).toHaveBeenLastCalledWith([]);
    await user.click(screen.getByRole("button", { name: /^Archived/ }));
    await user.click(await screen.findByRole("button", { name: /^Shelved,/ }));
    expect(retain).toHaveBeenLastCalledWith(["x"]);
    await user.click(row("Alpha"));
    expect(retain).toHaveBeenLastCalledWith(["x", "a"]);
    await user.click(back());
    expect(shown()).toBe("Archived · Shelved");
    await user.click(back());
    expect(shown()).toBeNull();
    await user.click(forward());
    expect(shown()).toBe("Archived · Shelved");
    act(() => source.remove({ sessions: ["x"] }));
    expect(shown()).toBeNull();
    expect(retain).toHaveBeenLastCalledWith(["a"]);
    await user.click(forward());
    expect(shown()).toBe("Alpha");
    await user.click(back());
    expect(shown()).toBeNull();
    expect(disabled(back())).toBe(true);
  });
});
