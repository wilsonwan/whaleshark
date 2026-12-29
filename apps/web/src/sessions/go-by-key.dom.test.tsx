import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { commandById, runCommand } from "../commands";
import { composerOf } from "../composer";
import { openedSessions } from "../palette";
import { writeSavedSetting } from "../saved-settings";
import { openPalette, openSettings } from "../shell";
import { chooseShowOnly } from "../sidebar-filter";
import { currentView, getHistory, goBack, renderApp, showView, toggleSidebar } from "../test/app";
import { useFastClock } from "../test/fast-clock";
import { day, minute, needing, project, session } from "../test/sessions";
import { createMockSource, type MockOptions } from "./mock";
import type { Session } from "./model";

beforeEach(useFastClock);

const projects = [project("p1", "whaleshark"), project("p2", "api-gateway")];
const inDesktop = { platform: "linux" } as const;

const inOrder = (ids: string, fields: Partial<Record<string, Partial<Session>>> = {}) =>
  ids
    .split("")
    .map((id, index) =>
      session(id, { lastActivity: Date.now() - (index + 1) * minute, ...fields[id] } as object),
    );

function start(sessions: Session[], open?: string, options: MockOptions = {}) {
  const source = createMockSource({ projects, sessions }, options);
  const app = renderApp({ source, desktop: inDesktop });
  if (open) show(open);
  return { ...app, source };
}

const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const show = (id: string) => act(() => showView({ kind: "session", id }));

function openId() {
  const view = currentView(getHistory());
  return view.kind === "session" ? view.id : view.kind;
}

const rowOf = (id: string) => document.querySelector<HTMLElement>(`button[data-row-id="${id}"]`)!;

/** Which rows show a number or another key now, as "a1 b2". */
const caps = () =>
  [...document.querySelectorAll<HTMLElement>("[data-place]")]
    .map((cap) => cap.closest<HTMLElement>("[data-row-id]")!.dataset.rowId! + cap.textContent)
    .join(" ");

const ctrl = (keys: string) => `{Control>}${keys}{/Control}`;

async function hasFocusIn(id: string) {
  await waitFor(() => {
    expect(composerOf(id)).toBeTruthy();
    expect(document.activeElement).toBe(composerOf(id));
  });
}

describe("the numbers", () => {
  test("come once Ctrl was held alone for a moment, and go with it, with any other key and with the focus", async () => {
    const { user } = start(inOrder("abcdefghijk"));
    const name = rowOf("a").getAttribute("aria-label");
    await user.keyboard("{Control>}");
    await wait(290);
    expect(caps()).toBe("");
    await wait(20);
    expect(caps()).toBe("a1 b2 c3 d4 e5 f6 g7 h8 i9");
    expect(rowOf("a").getAttribute("aria-label")).toBe(name);
    expect(document.querySelector("[data-place]")!.getAttribute("aria-hidden")).toBe("true");
    await user.keyboard("{/Control}");
    expect(caps()).toBe("");
    await wait(1000);
    expect(caps()).toBe("");

    for (const other of ["c", "{Shift}"]) {
      await user.keyboard("{Control>}");
      await wait(310);
      expect(caps()).not.toBe("");
      await user.keyboard(other);
      expect(caps()).toBe("");
      await user.keyboard("2");
      await wait(1000);
      expect(caps()).toBe("");
      await user.keyboard("{/Control}");
    }

    await user.keyboard("{Control>}");
    await wait(310);
    fireEvent.blur(window);
    expect(caps()).toBe("");
    await user.keyboard("{/Control}{Control>}");
    await wait(310);
    fireEvent.pointerMove(document.body, { ctrlKey: true });
    expect(caps()).not.toBe("");
    fireEvent.pointerMove(document.body);
    expect(caps()).toBe("");
  });

  test("stay away from Ctrl+C, and stay on the screen from one number to the next", async () => {
    const { user } = start(inOrder("abc"));
    await user.keyboard("{Control>}");
    await wait(200);
    await user.keyboard("c");
    await wait(1000);
    expect(caps()).toBe("");
    await user.keyboard("{/Control}{Control>}");
    await wait(310);
    await user.keyboard("2");
    expect(openId()).toBe("b");
    expect(caps()).toBe("a1 b2 c3");
    await user.keyboard("3");
    expect(openId()).toBe("c");
    expect(caps()).toBe("a1 b2 c3");
    await user.keyboard("{/Control}");
    expect(caps()).toBe("");
  });

  test("count the rows as drawn: with a filter, in groups with a closed fold, and without subagents and drawers", async () => {
    const old = { lastActivity: Date.now() - 3 * day };
    const { user } = start([
      ...inOrder("abcd", { b: { project: "p2" }, d: { project: "p2" } }),
      session("a1", { parent: "a", state: "working" }),
      session("e", { project: "p2", ...old }),
      session("f", { snoozedUntil: Date.now() + day }),
    ]);
    const shown = async () => {
      await user.keyboard("{Control>}");
      await wait(310);
      const now = caps();
      await user.keyboard("{/Control}");
      return now;
    };
    await user.click(screen.getByRole("button", { name: "Show subagents of Session a" }));
    expect(rowOf("a1")).toBeTruthy();
    expect(await shown()).toBe("a1 b2 c3 d4");
    await user.click(screen.getByRole("button", { name: /^Earlier/ }));
    expect(await screen.findByRole("list", { name: "Earlier" })).toBeTruthy();
    expect(await shown()).toBe("a1 b2 c3 d4");
    act(() => writeSavedSetting("sidebar.grouping", "project"));
    expect(await shown()).toBe("a1 c2 b3 d4");
    await user.click(screen.getByRole("button", { name: /^Earlier/ }));
    expect(await shown()).toBe("a1 c2 b3 d4 e5");
    act(() => chooseShowOnly({ projects: new Set(["api-gateway"]) }));
    expect(await shown()).toBe("b1 d2 e3");
    act(() => writeSavedSetting("sidebar.grouping", "none"));
    act(() => chooseShowOnly({ projects: new Set() }));
    await user.click(screen.getByRole("button", { name: "1 working" }));
    expect(await shown()).toBe("");
  });

  test("give way to the last part of another key while exactly its other keys are held", async () => {
    const { user } = start(inOrder("abc"));
    act(() =>
      writeSavedSetting("keyboard.shortcuts", {
        "session.place1": "Alt+Q",
        "session.place2": null,
        "session.place3/2": "Ctrl+Alt+PageUp",
      }),
    );
    await user.keyboard("{Alt>}");
    await wait(310);
    expect(caps()).toBe("aQ");
    await user.keyboard("{Control>}");
    expect(caps()).toBe("");
    await wait(310);
    expect(caps()).toBe("cPgUp");
    await user.keyboard("{/Control}{/Alt}{Control>}");
    await wait(310);
    expect(caps()).toBe("c3");
    await user.keyboard("{/Control}{Alt>}q{/Alt}");
    expect(openId()).toBe("a");
  });

  test("do not show, and open nothing, under the palette, a dialog, a menu and Getting started", async () => {
    const { user } = start(inOrder("abc"), "a");
    const nothing = async () => {
      await user.keyboard("{Control>}");
      await wait(310);
      expect(caps()).toBe("");
      for (const key of ["2", "{Tab}", "e"]) await user.keyboard(key);
      await user.keyboard("{/Control}");
      await wait(310);
      expect(screen.queryByRole("listbox", { name: "Last visited" })).toBeNull();
    };
    act(() => openPalette());
    await screen.findByRole("dialog", { name: "Command palette" });
    await nothing();
    expect(openId()).toBe("a");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    act(() => void runCommand(commandById("help.shortcuts")));
    await screen.findByRole("dialog", { name: "Keyboard shortcuts" });
    await nothing();
    expect(openId()).toBe("a");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    fireEvent.contextMenu(rowOf("b"));
    await screen.findByRole("menu");
    await nothing();
    expect(openId()).toBe("a");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

    act(() => showView({ kind: "start" }));
    await nothing();
    expect(openId()).toBe("start");
  });

  test("leave Ctrl and a click alone, which marks rows", async () => {
    const { user } = start(inOrder("abc"), "a");
    await user.keyboard("{Control>}");
    await wait(310);
    await user.click(rowOf("b"));
    await user.click(rowOf("c"));
    expect(caps()).toBe("a1 b2 c3");
    await user.keyboard("{/Control}");
    expect(openId()).toBe("a");
    expect(rowOf("b").getAttribute("aria-label")).toContain("selected");
    expect(rowOf("c").getAttribute("aria-label")).toContain("selected");
  });
});

describe("going to a place", () => {
  test("Ctrl and a number opens that row at once, also with the sidebar hidden and from the settings", async () => {
    const { user, source } = start(inOrder("abcde", { c: { unread: true } }));
    await user.keyboard(ctrl("3"));
    expect(openId()).toBe("c");
    await hasFocusIn("c");
    await waitFor(() =>
      expect(source.getState()!.sessions.find(({ id }) => id === "c")!.unread).toBe(false),
    );
    act(toggleSidebar);
    await user.keyboard(ctrl("1"));
    expect(openId()).toBe("a");
    act(() => openSettings("general"));
    expect(openId()).toBe("settings");
    await user.keyboard(ctrl("2"));
    expect(openId()).toBe("b");
    await hasFocusIn("b");
  });

  test("a number without a row, a key held down and the open session change nothing", async () => {
    const { user } = start(inOrder("abcde"), "b");
    const before = getHistory();
    const pressed = new KeyboardEvent("keydown", {
      key: "7",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    act(() => void document.body.dispatchEvent(pressed));
    expect(pressed.defaultPrevented).toBe(true);
    await user.keyboard(ctrl("2"));
    fireEvent.keyDown(document.body, { key: "Tab", ctrlKey: true, repeat: true });
    expect(getHistory()).toBe(before);
  });

  test("the order stands still while Ctrl is held, and counts anew after that", async () => {
    const { user, source } = start(inOrder("abcd", { a: { unread: true } }));
    act(() => writeSavedSetting("sidebar.grouping", "state"));
    await user.keyboard("{Control>}1");
    await waitFor(() =>
      expect(source.getState()!.sessions.find(({ id }) => id === "a")!.unread).toBe(false),
    );
    act(() => source.put({ sessions: [session("d", { state: "working" })] }));
    await wait(310);
    expect(caps()).toBe("d4 a1 b2 c3");
    await user.keyboard("4");
    expect(openId()).toBe("d");
    await user.keyboard("2");
    expect(openId()).toBe("b");
    act(() => source.remove({ sessions: ["c"] }));
    await user.keyboard("3");
    expect(openId()).toBe("b");
    await user.keyboard("{Tab}");
    expect(openId()).toBe("d");
    await user.keyboard("{/Control}");
    await user.keyboard(ctrl("2"));
    expect(openId()).toBe("a");
  });
});

describe("the next and the previous session", () => {
  const next = "{Tab}";
  const previous = "{Shift>}{Tab}{/Shift}";

  test("go through the list and round both ends, and hold its order from the first press", async () => {
    const { user, source } = start(inOrder("abc", { b: { unread: true } }), "a");
    await user.keyboard(`{Control>}${next}`);
    expect(openId()).toBe("b");
    await hasFocusIn("b");
    act(() => source.put({ sessions: [session("c", { lastActivity: Date.now() + minute })] }));
    await user.keyboard(next);
    expect(openId()).toBe("c");
    await user.keyboard(next);
    expect(openId()).toBe("a");
    await user.keyboard(previous);
    expect(openId()).toBe("c");
    await user.keyboard(`{/Control}${ctrl(next)}`);
    expect(openId()).toBe("a");
  });

  test("start from the session above an open subagent, and from an end when none of the list is open", async () => {
    const { user } = start(
      [
        ...inOrder("abc"),
        session("b1", { parent: "b" }),
        session("b2", { parent: "b1", state: "working" }),
      ],
      "b2",
    );
    await user.keyboard(ctrl(next));
    expect(openId()).toBe("c");
    show("b1");
    await user.keyboard(ctrl(previous));
    expect(openId()).toBe("a");
    act(() => showView({ kind: "new" }));
    await user.keyboard(ctrl(next));
    expect(openId()).toBe("a");
    act(() => showView({ kind: "missions" }));
    await user.keyboard(ctrl(previous));
    expect(openId()).toBe("c");
  });

  test("bring the row into sight again when it moves because it was read", async () => {
    let read = () => {};
    const held = new Promise<undefined>((done) => (read = () => done(undefined)));
    const { user } = start(
      inOrder("abcd", {
        a: { unread: true },
        c: { state: "working" } as object,
        d: { unread: true },
      }),
      "b",
      { gate: (action, id) => (id === "a" ? held : undefined) },
    );
    act(() => writeSavedSetting("sidebar.grouping", "state"));
    const seen: number[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      if (this !== rowOf("a")) return;
      seen.push([...document.querySelectorAll("button[data-row-id]")].indexOf(this));
    };
    try {
      await user.keyboard(ctrl("2"));
      expect(openId()).toBe("a");
      await wait(0);
      expect(seen).toEqual([1]);
      read();
      await waitFor(() => expect(seen).toEqual([1, 2]));
    } finally {
      Reflect.deleteProperty(Element.prototype, "scrollIntoView");
    }
  });
});

describe("the last visited session", () => {
  const list = () => screen.queryByRole("listbox", { name: "Last visited" });
  const options = () =>
    within(list()!)
      .getAllByRole("option")
      .map((option) => option.dataset.visit)
      .join("");
  const chosen = () =>
    within(list()!).getByRole<HTMLElement>("option", { selected: true }).dataset.visit;

  function visited(ids: string, sessions = inOrder("abcd")) {
    const app = start(sessions);
    for (const id of ids) show(id);
    return app;
  }

  test("a short press goes there without a list, and a second one comes back", async () => {
    const { user } = visited("cba");
    await user.keyboard("{Control>}e");
    await wait(100);
    expect(list()).toBeNull();
    expect(openId()).toBe("a");
    await user.keyboard("{/Control}");
    expect(openId()).toBe("b");
    await hasFocusIn("b");
    await user.keyboard(ctrl("e"));
    expect(openId()).toBe("a");
    await wait(1000);
    expect(list()).toBeNull();
  });

  test("Back and Forward are visits too", async () => {
    const { user } = visited("abc");
    act(goBack);
    act(goBack);
    expect(openId()).toBe("a");
    expect(openedSessions().map(({ id }) => id)).toEqual(["a", "b", "c"]);
    await user.keyboard(ctrl("e"));
    expect(openId()).toBe("b");
    act(goBack);
    act(() => void runCommand(commandById("history.forward")));
    await user.keyboard(ctrl("e"));
    expect(openId()).toBe("a");
  });

  test("the list opens after a moment, with the open session on top and the one before it chosen", async () => {
    const { user } = visited("cba", [...inOrder("abcd"), session("x", { parent: "a" })]);
    await user.keyboard("{Control>}e");
    await wait(160);
    expect(options()).toBe("abcd");
    expect(chosen()).toBe("b");
    expect(within(list()!).getByText("Open").closest("[data-visit]")!.textContent).toContain(
      "Session a",
    );
    expect(document.querySelector('[aria-live="assertive"]')!.textContent).toBe("Session b");
    expect(screen.getByText(/let go to open/).parentElement!.textContent).toBe(
      "Ctrl: let go to open",
    );
    await user.keyboard("{/Control}");
    expect(list()).toBeNull();
    expect(openId()).toBe("b");
    await hasFocusIn("b");
  });

  test("a second press opens the list at once, and the keys go down, up and round", async () => {
    const { user } = visited("cba");
    await user.keyboard("{Control>}ee");
    expect(chosen()).toBe("c");
    await user.keyboard("{Tab}");
    expect(chosen()).toBe("d");
    await user.keyboard("e");
    expect(chosen()).toBe("a");
    await user.keyboard("{Shift>}e{Tab}{/Shift}");
    expect(chosen()).toBe("c");
    await user.keyboard("{ArrowUp}");
    expect(chosen()).toBe("b");
    await user.keyboard("{ArrowDown}");
    expect(chosen()).toBe("c");
    fireEvent.keyDown(document.body, { key: "e", ctrlKey: true, repeat: true });
    expect(chosen()).toBe("d");
    await user.keyboard("k2{/Control}");
    expect(openId()).toBe("d");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("Esc, a lost focus and a click beside it open nothing, and leave the message box as it was", async () => {
    const { user } = visited("ba");
    await hasFocusInAfterClick("a", user);
    const box = composerOf("a")!;
    await user.keyboard("half a thought");
    box.setSelectionRange(4, 6);
    const open = async () => {
      await user.keyboard("{Control>}e");
      await wait(160);
      expect(chosen()).toBe("b");
      expect(document.activeElement).toBe(box);
    };
    const isUntouched = () => {
      expect(list()).toBeNull();
      expect(openId()).toBe("a");
      expect(document.activeElement).toBe(box);
      expect([box.value, box.selectionStart, box.selectionEnd]).toEqual(["half a thought", 4, 6]);
    };
    await open();
    await user.keyboard("{Escape}");
    isUntouched();
    await user.keyboard("{/Control}");
    isUntouched();
    await open();
    fireEvent.blur(window);
    isUntouched();
    await user.keyboard("{/Control}");
    isUntouched();
    await open();
    await user.click(document.querySelector("[data-visits]")!);
    isUntouched();
    await user.keyboard("{/Control}");
    isUntouched();
  });

  test("a click opens its row, and the pointer chooses only when it moves", async () => {
    const { user } = visited("cba");
    await user.keyboard("{Control>}e");
    await wait(160);
    const option = (id: string) => list()!.querySelector(`[data-visit="${id}"]`)!;
    const at = { ctrlKey: true, clientX: 10, clientY: 10 };
    fireEvent.pointerMove(option("d"), at);
    fireEvent.pointerMove(option("d"), at);
    expect(chosen()).toBe("b");
    fireEvent.pointerMove(option("d"), { ...at, clientY: 12 });
    expect(chosen()).toBe("d");
    await user.click(option("c"));
    expect(list()).toBeNull();
    expect(openId()).toBe("c");
    await user.keyboard("{/Control}");
    expect(openId()).toBe("c");
  });

  test("a session deleted meanwhile opens nothing, and the order stays", async () => {
    const { user, source } = visited("cba");
    await user.keyboard("{Control>}e");
    await wait(160);
    act(() => source.put({ sessions: [session("d", { lastActivity: Date.now() + minute })] }));
    act(() => source.remove({ sessions: ["b"] }));
    expect(options()).toBe("abcd");
    await user.keyboard("{/Control}");
    expect(openId()).toBe("a");
  });

  test("without an open session the first row is chosen, and with no other session the key does nothing", async () => {
    const { user, source } = visited("ba");
    act(() => showView({ kind: "new" }));
    await user.keyboard("{Control>}e");
    await wait(160);
    expect(options()).toBe("abcd");
    expect(chosen()).toBe("a");
    expect(within(list()!).queryByText("Open")).toBeNull();
    await user.keyboard("{/Control}");
    expect(openId()).toBe("a");
    act(() => source.remove({ sessions: ["b", "c", "d"] }));
    await user.keyboard("{Control>}e");
    await wait(160);
    expect(list()).toBeNull();
    await user.keyboard("{/Control}");
    expect(openId()).toBe("a");
  });

  test("another key holds the list with its own Ctrl and Alt, and one without either goes straight there", async () => {
    const { user } = visited("cba");
    act(() =>
      writeSavedSetting("keyboard.shortcuts", {
        "session.recent": "Ctrl+Alt+J",
        "session.recent/2": "F7",
      }),
    );
    await user.keyboard("{Control>}{Alt>}jj");
    expect(chosen()).toBe("c");
    expect(screen.getByText(/let go to open/).parentElement!.textContent).toBe(
      "CtrlAlt: let go to open",
    );
    await user.keyboard("{/Alt}");
    expect(openId()).toBe("c");
    await user.keyboard("{/Control}{F7}");
    expect(openId()).toBe("a");
    act(() => writeSavedSetting("keyboard.shortcuts", { "session.recent": "Ctrl+Tab" }));
    await user.keyboard("{Control>}{Tab}{Tab}{Shift>}{Tab}{/Shift}{/Control}");
    expect(openId()).toBe("c");
  });

  test("the palette goes straight there", async () => {
    const { user } = visited("cba");
    act(() => openPalette());
    await user.type(await screen.findByRole("combobox"), "last visited");
    await user.click(await screen.findByRole("option", { name: /Last visited session/ }));
    expect(openId()).toBe("b");
    await hasFocusIn("b");
  });

  test("the list says what each session is about: its folder, its state or time, and its agent", async () => {
    const { user } = visited("cb", [
      ...inOrder("ab", { a: { state: "working" } as object }),
      needing("c", "approval", Date.now(), { project: "p2" }),
    ]);
    await user.keyboard("{Control>}ee");
    const marks = [...list()!.querySelectorAll<HTMLElement>("[data-visit]")].map((option) => [
      option.dataset.visit,
      option.querySelector<HTMLElement>("[data-mark]")?.dataset.mark ?? "2m",
      option.textContent.includes("api-gateway"),
    ]);
    expect(marks).toEqual([
      ["b", "2m", false],
      ["c", "asks", true],
      ["a", "working", false],
    ]);
    expect(list()!.querySelector('[data-visit="b"]')!.textContent).toContain("2m");
    await user.keyboard("{Escape}{/Control}");
  });
});

type User = ReturnType<typeof renderApp>["user"];

async function hasFocusInAfterClick(id: string, user: User) {
  await waitFor(() => expect(composerOf(id)).toBeTruthy());
  await user.click(composerOf(id)!);
}

describe("from the terminal", () => {
  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    vi.stubGlobal("matchMedia", () => ({
      matches: false,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
    }));
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  test("a number and the next session work and lead to the message box, and Ctrl+E stays there", async () => {
    const { user } = start(inOrder("abc"), "a");
    const terminal = async () => {
      act(() => void runCommand(commandById("terminal.new")));
      await act(() => vi.dynamicImportSettled());
      const input = await waitFor(() => {
        const found = document.querySelector<HTMLElement>("[data-terminal-input]");
        expect(found).toBeTruthy();
        return found!;
      });
      act(() => input.focus());
      expect(document.activeElement).toBe(input);
      return input;
    };
    await terminal();
    await user.keyboard(ctrl("e"));
    expect(openId()).toBe("a");
    await user.keyboard(ctrl("2"));
    expect(openId()).toBe("b");
    await hasFocusIn("b");
    await terminal();
    await user.keyboard(ctrl("{Tab}"));
    expect(openId()).toBe("c");
    await hasFocusIn("c");
  });
});
