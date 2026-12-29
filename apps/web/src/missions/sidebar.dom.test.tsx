import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { currentView, getHistory, renderApp, showView } from "../test/app";
import { projectsSource } from "../test/missions";
import { hour, session, T0, useFakeClock } from "../test/sessions";
import { restoreRealTimers } from "../test/timers";
import { readSavedSetting, writeSavedSetting } from "../saved-settings";
import { failed, showSession } from "../sessions";
import { MissionIcon } from "./Icon";

vi.mock("./Icon", { spy: true });

beforeEach(() => useFakeClock());
afterEach(restoreRealTimers);

const idOf = (name: string) => name.padEnd(22, "_");
const nav = () => within(screen.getByRole("navigation", { name: "Projects" }));
const row = (name: string) => nav().getByRole("button", { name });
const line = (name: string) => row(name).closest("li")!;
const rows = () =>
  nav()
    .queryAllByRole("listitem")
    .map((item) => item.querySelector('[data-control="open"]')!.getAttribute("aria-label"));
const entry = () => nav().getByRole("button", { name: "Projects" });
const plus = () => nav().getByRole("button", { name: "New project…" });
const fold = () => nav().getByRole("button", { name: "Projects in the sidebar" });
const order = () => readSavedSetting("sidebar.projectOrder").map((id) => id.replaceAll("_", ""));
const focused = (element: () => Element) =>
  vi.waitFor(() => expect(document.activeElement).toBe(element()));

/** Three pinned projects, the one pinned last first, and two others, the newest first. */
const street = () =>
  projectsSource([
    { name: "Shop", chat: { pinnedAt: 3 }, needsYou: 2 },
    { name: "Garden", chat: { pinnedAt: 2 } },
    { name: "Letters", chat: { pinnedAt: 1 } },
    { name: "Bread", createdAt: T0 - hour, chat: { unread: true } },
    { name: "Bikes", createdAt: T0 - 2 * hour },
  ]);

function open(source = street()) {
  const app = renderApp({ source });
  const isPinned = (name: string) =>
    source.getState()!.sessions.find(({ id }) => id === name)!.pinnedAt !== null;
  return { ...app, source, isPinned };
}

function drag(name: string, to: number, end = true) {
  for (const [at, item] of nav().getAllByRole("listitem").entries())
    item.getBoundingClientRect = () => new DOMRect(0, at * 30, 100, 30);
  const from = rows().indexOf(name) * 30 + 15;
  fireEvent.pointerDown(row(name), { button: 0, clientY: from, pointerType: "mouse" });
  fireEvent.pointerMove(window, { clientY: to });
  if (end) fireEvent.pointerUp(window);
}

test("the first sign that is true stands at the end of a row", () => {
  open(
    projectsSource([
      { name: "All", needsYou: 120, chat: { unread: true, state: "working", workingSince: 1 } },
      { name: "Busy", chat: { unread: true, state: "working", workingSince: 1 } },
      { name: "Threads", chat: { unread: true }, working: 2 },
      { name: "New", chat: { unread: true } },
      { name: "Quiet" },
    ]),
  );
  const signOf = (name: string) => {
    const mark = row(name).querySelector<HTMLElement>("[data-mark]");
    return [mark?.dataset.mark, mark?.textContent, row(name).getAttribute("aria-description")];
  };
  expect(signOf("All")).toEqual(["asks", "99+", "120 for you"]);
  expect(signOf("Busy")).toEqual(["working", "", "Working"]);
  expect(signOf("Threads")).toEqual(["working", "", "Working"]);
  expect(signOf("New")).toEqual(["unread", "", "Something new"]);
  expect(signOf("Quiet")).toEqual([undefined, undefined, null]);
});

test("the dot moves as long as a thread works, also while the coordinator rests", () => {
  const { source } = open(projectsSource([{ name: "Shop", working: 1 }]));
  const mark = () => row("Shop").querySelector<HTMLElement>("[data-mark]")?.dataset.mark;
  expect(mark()).toBe("working");
  const thread = source.getState()!.sessions.find(({ id }) => id === "Shop-0")!;
  act(() => source.put({ sessions: [{ ...thread, state: "done" } as typeof thread] }));
  expect(mark()).toBeUndefined();
});

test("the plus opens the form over a session, and Escape gives the focus back", async () => {
  const { user, source } = open();
  act(() => source.put({ sessions: [session("mine", { title: "Tidy the desk" })] }));
  act(() => showSession(source, "mine"));
  await user.click(plus());
  expect(await screen.findByRole("dialog", { name: "New project" })).toBeTruthy();
  expect(currentView(getHistory())).toMatchObject({ kind: "session", id: "mine" });
  await focused(() => screen.getByRole("textbox", { name: "Name" }));
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
  await focused(plus);
});

test("the command search starts a new project too", async () => {
  const { user } = open();
  await user.keyboard("{Control>}k{/Control}");
  await user.keyboard("new project");
  await user.click(await screen.findByRole("option", { name: /^New project/ }));
  expect(await screen.findByRole("dialog", { name: "New project" })).toBeTruthy();
});

test("folded, one sign stands for every project, also after a reload", async () => {
  const { user, source, unmount } = open();
  expect(entry().getAttribute("aria-description")).toBeNull();
  await user.click(fold());
  expect(rows()).toEqual([]);
  expect(fold().getAttribute("aria-expanded")).toBe("false");
  expect(entry().getAttribute("aria-description")).toBe("2 for you");
  expect(entry().querySelector("[data-mark]")!.textContent).toBe("2");
  unmount();
  open(source);
  expect(rows()).toEqual([]);
  await user.click(fold());
  expect(rows()).toHaveLength(5);
});

test("a dragged row stays where it is dropped, and a press without a movement opens it", async () => {
  const { user } = open();
  expect(rows()).toEqual(["Shop", "Garden", "Letters", "Bread", "Bikes"]);
  drag("Letters", 2);
  expect(rows()).toEqual(["Letters", "Shop", "Garden", "Bread", "Bikes"]);
  expect(order()).toEqual(["Letters", "Shop", "Garden"]);
  drag("Letters", 149);
  expect(rows()).toEqual(["Shop", "Garden", "Letters", "Bread", "Bikes"]);
  expect(currentView(getHistory()).kind).not.toBe("mission");
  drag("Shop", 17);
  expect(rows()[0]).toBe("Shop");
  await user.click(row("Shop"));
  expect(currentView(getHistory())).toMatchObject({ kind: "mission", id: idOf("Shop") });
});

test("Escape puts a dragged row back", () => {
  open();
  drag("Letters", 2, false);
  expect(rows()[0]).toBe("Letters");
  fireEvent.keyDown(document.body, { key: "Escape" });
  expect(rows()).toEqual(["Shop", "Garden", "Letters", "Bread", "Bikes"]);
  fireEvent.pointerUp(window);
  expect(order()).toEqual([]);
});

test("a row dropped among the pinned ones is pinned there, and below them it stays", async () => {
  const { source, isPinned } = open();
  drag("Bikes", 32);
  expect(rows()).toEqual(["Shop", "Bikes", "Garden", "Letters", "Bread"]);
  await waitFor(() => expect(isPinned("Bikes")).toBe(true));
  expect(order()).toEqual(["Shop", "Bikes", "Garden", "Letters"]);
  const pin = vi.spyOn(source, "pin");
  drag("Bread", 122);
  expect(pin).not.toHaveBeenCalled();
});

test("when a dropped row cannot be pinned, it goes back and says why", async () => {
  const source = street();
  vi.spyOn(source, "pin").mockResolvedValue(failed("The disk is full."));
  open(source);
  drag("Bikes", 2);
  expect(await within(line("Bikes")).findByText("The disk is full.")).toBeTruthy();
  expect(rows()).toEqual(["Shop", "Garden", "Letters", "Bread", "Bikes"]);
  expect(order()).not.toContain("Bikes");
});

test("Move in the menu and Alt with an arrow move a pinned row", async () => {
  const { user } = open();
  act(() => writeSavedSetting("sidebar.projectOrder", ["away", idOf("Shop")]));
  act(() => row("Shop").focus());
  await user.keyboard("{Shift>}{F10}{/Shift}");
  await focused(() => screen.getByRole("menu"));
  await user.keyboard("m");
  await vi.waitFor(() =>
    expect(row("Shop").getAttribute("aria-description")).toBe("Up and Down move it, Enter ends"),
  );
  await focused(() => row("Shop"));
  expect(rows().slice(0, 3)).toEqual(["Garden", "Letters", "Shop"]);
  await user.keyboard("{ArrowUp}");
  expect(rows().slice(0, 3)).toEqual(["Garden", "Shop", "Letters"]);
  expect(nav().getByRole("status").textContent).toBe("Now 2 of 3.");
  await user.keyboard("{ArrowUp}{ArrowUp}{Enter}");
  expect(rows().slice(0, 3)).toEqual(["Shop", "Garden", "Letters"]);
  expect(order()).toEqual(["away", "Shop", "Garden", "Letters"]);
  expect(currentView(getHistory()).kind).not.toBe("mission");
  await user.keyboard("{ArrowDown}");
  expect(document.activeElement).toBe(row("Garden"));
  await user.keyboard("{Alt>}{ArrowDown}{/Alt}");
  expect(rows().slice(0, 3)).toEqual(["Shop", "Letters", "Garden"]);
  expect(document.activeElement).toBe(row("Garden"));
  await user.keyboard("{Alt>}{ArrowDown}{/Alt}");
  expect(rows().slice(0, 3)).toEqual(["Shop", "Letters", "Garden"]);
});

test("a new pin stands on top, and a pin that is taken away leaves the order", async () => {
  const { user, isPinned } = open();
  drag("Letters", 2);
  act(() => row("Bikes").focus());
  await user.keyboard("{Shift>}{F10}{/Shift}");
  await focused(() => screen.getByRole("menu"));
  expect(screen.queryByRole("menuitem", { name: "Move" })).toBeNull();
  await user.keyboard("p");
  expect(rows()).toEqual(["Bikes", "Letters", "Shop", "Garden", "Bread"]);
  await focused(() => row("Bikes"));
  act(() => row("Letters").focus());
  await user.keyboard("{Shift>}{F10}{/Shift}");
  await focused(() => screen.getByRole("menu"));
  await user.keyboard("p");
  await waitFor(() => expect(isPinned("Letters")).toBe(false));
  await waitFor(() => expect(order()).toEqual(["Shop", "Garden"]));
});

test("the rows are one stop of Tab, and the next one is the menu of the row", async () => {
  const { user } = open();
  act(() => fold().focus());
  await user.tab();
  expect(document.activeElement).toBe(row("Shop"));
  await user.keyboard("{ArrowDown}{ArrowDown}{End}{ArrowDown}");
  expect(document.activeElement).toBe(row("Bikes"));
  await user.tab();
  expect(document.activeElement).toBe(
    within(line("Bikes")).getByRole("button", { name: "Actions" }),
  );
  await user.tab();
  expect(
    screen.getByRole("navigation", { name: "Projects" }).contains(document.activeElement),
  ).toBe(false);
  act(() => row("Bikes").focus());
  await user.keyboard("{Home}{Enter}");
  expect(currentView(getHistory())).toMatchObject({ kind: "mission", id: idOf("Shop") });
});

test("a name is changed in its row", async () => {
  const { user } = open();
  act(() => row("Garden").focus());
  await user.keyboard("{F2}");
  await user.keyboard("Park{Enter}");
  await focused(() => row("Park"));
  await user.keyboard("{F2}");
  await user.keyboard("Wood{Escape}");
  expect(document.activeElement).toBe(row("Park"));
});

test("the next row gets the focus of an archived one, and the page stays", async () => {
  const { user } = open(projectsSource([{ name: "Bread", createdAt: 2 }, { name: "Bikes" }]));
  act(() => showView({ kind: "mission", machine: "local", id: idOf("Bread") }));
  for (const [name, next] of [
    ["Bikes", () => row("Bread")],
    ["Bread", entry],
  ] as const) {
    act(() => row(name).focus());
    await user.keyboard("{Shift>}{F10}{/Shift}");
    await focused(() => screen.getByRole("menu"));
    await user.keyboard("a");
    await user.click(await screen.findByRole("button", { name: "Archive" }));
    await waitFor(() => expect(rows()).not.toContain(name));
    await focused(next);
    expect(currentView(getHistory())).toMatchObject({ kind: "mission", id: idOf("Bread") });
  }
});

test("a new line of one session of 1,000 draws at most one card and one row again", () => {
  const source = projectsSource(
    Array.from({ length: 100 }, (_, index) => ({
      name: `P${String(index).padStart(2, "0")}`,
      updatedAt: T0 - index * hour,
      working: 9,
    })),
  );
  open(source);
  act(() => showView({ kind: "missions" }));
  const drawn = vi.mocked(MissionIcon);
  drawn.mockClear();
  const row = source.getState()!.sessions.find(({ id }) => id === "P07-3")! as Parameters<
    typeof session
  >[1];
  const line = (text: string) => ({ kind: "step", text }) as const;
  const put = (fields: object) =>
    act(() => source.put({ sessions: [session("P07-3", { ...row, ...fields })] }));
  put({ line: line("Reading the shop") });
  expect(drawn).not.toHaveBeenCalled();
  put({ line: line("Writing"), lastActivity: T0 - 3 * hour - 60_000 });
  expect(drawn.mock.calls.length).toBeLessThanOrEqual(2);
  expect(drawn).toHaveBeenCalled();
});

test("opening a project takes away the mark that a person set, and a mark set there stays", async () => {
  const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const { user, source } = open();
  const mark = () => row("Bikes").querySelector<HTMLElement>("[data-mark]")?.dataset.mark;
  const setMark = () =>
    act(async () => {
      await source.markUnread("Bikes");
    });
  await setMark();
  expect(mark()).toBe("unread");
  await user.click(row("Bikes"));
  expect(mark()).toBeUndefined();
  await screen.findByRole("textbox", { name: "Message" });
  await setMark();
  for (const isFocused of [false, true]) {
    hasFocus.mockReturnValue(isFocused);
    act(() => void window.dispatchEvent(new Event(isFocused ? "focus" : "blur")));
  }
  expect(mark()).toBe("unread");
  await user.click(row("Bikes"));
  expect(mark()).toBeUndefined();
  hasFocus.mockRestore();
});
