import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, test, vi } from "vite-plus/test";
import { createMockSource } from "../sessions/mock";
import { newSessionView, renderApp } from "../test/app";
import { minute, project, session } from "../test/sessions";
import { getHistory } from "./history";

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
  return main().querySelector(".font-semibold")?.textContent ?? null;
}

describe("back and forward", () => {
  test("the buttons sit in the sidebar's top bar, disabled with nowhere to go", () => {
    start();
    expect(within(sidebar()!).getByRole("button", { name: "Go back" })).toBe(back());
    expect(disabled(back())).toBe(true);
    expect(disabled(forward())).toBe(true);
  });

  test("opening views adds them, and the buttons move through them without adding", async () => {
    const { user } = start();
    await user.click(row("Alpha"));
    await user.click(row("Alpha"));
    await user.click(row("Beta"));
    expect(getHistory().views).toHaveLength(3);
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
    expect(getHistory().views).toHaveLength(3);
    expect(disabled(forward())).toBe(true);
  });

  test("opening a view after going back drops the views ahead", async () => {
    const { user } = start();
    await user.click(row("Alpha"));
    await user.click(row("Beta"));
    await user.click(back());
    await user.click(row("Gamma"));
    expect(disabled(forward())).toBe(true);
    await user.click(back());
    expect(shown()).toBe("Alpha");
  });

  test("Alt+Left and Alt+Right go back and forward", async () => {
    const { user } = start();
    await user.click(row("Alpha"));
    await user.click(row("Beta"));
    await user.keyboard("{Alt>}{ArrowLeft}{/Alt}");
    expect(shown()).toBe("Alpha");
    await user.keyboard("{Alt>}{ArrowRight}{/Alt}");
    expect(shown()).toBe("Beta");
  });

  test("the mouse's back and forward buttons work anywhere in the window", async () => {
    const { user } = start();
    await user.click(row("Alpha"));
    await user.click(row("Beta"));
    const down = fireEvent.mouseDown(main(), { button: 3 });
    fireEvent.mouseUp(main(), { button: 3 });
    expect(down).toBe(false);
    expect(shown()).toBe("Alpha");
    fireEvent.mouseDown(sidebar()!, { button: 4 });
    fireEvent.mouseUp(sidebar()!, { button: 4 });
    expect(shown()).toBe("Beta");
  });

  test("the palette offers Go back and Go forward when there is somewhere to go", async () => {
    const { user } = start();
    await user.click(row("Alpha"));
    await user.keyboard("{Control>}k{/Control}");
    await screen.findByRole("dialog", { name: "Command palette" });
    await user.keyboard("go back{Enter}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(shown()).toBeNull();
  });

  test("nothing happens while the palette or the settings window is open", async () => {
    const { user } = start();
    await user.click(row("Alpha"));
    await user.keyboard("{Control>}k{/Control}");
    await screen.findByRole("dialog", { name: "Command palette" });
    await user.keyboard("{Alt>}{ArrowLeft}{/Alt}");
    fireEvent.mouseUp(document.body, { button: 3 });
    expect(getHistory().index).toBe(1);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await user.keyboard("{Control>},{/Control}");
    await screen.findByRole("dialog", { name: "General" });
    await user.keyboard("{Alt>}{ArrowLeft}{/Alt}");
    fireEvent.mouseUp(document.body, { button: 3 });
    expect(getHistory().index).toBe(1);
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

  test("the views of a removed session are skipped, and the open one gives way to the New session view", async () => {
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
  });

  test("with every other view gone, both buttons are disabled", async () => {
    const { user, source } = start();
    await user.click(row("Alpha"));
    await user.click(row("Beta"));
    await user.click(back());
    act(() => source.remove({ sessions: ["b"] }));
    act(() => source.remove({ sessions: ["a"] }));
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
    expect(shown()).toBe("Shelved");
    await user.click(back());
    expect(shown()).toBeNull();
    await user.click(forward());
    expect(shown()).toBe("Shelved");
    act(() => source.remove({ sessions: ["x"] }));
    expect(shown()).toBeNull();
    expect(retain).toHaveBeenLastCalledWith(["a"]);
    await user.click(forward());
    expect(shown()).toBe("Alpha");
    await user.click(back());
    expect(shown()).toBeNull();
    expect(disabled(back())).toBe(true);
  });

  test("the app adds nothing to the browser's history", async () => {
    const { user } = start();
    const length = window.history.length;
    const push = vi.spyOn(window.history, "pushState");
    await user.click(row("Alpha"));
    await user.click(back());
    expect(push).not.toHaveBeenCalled();
    expect(window.history.length).toBe(length);
  });
});
