import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { mediaPageBytes, missionsFeature } from "@whaleshark/protocol";
import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from "vite-plus/test";
import { readDesktop } from "../desktop";
import { failed, MissionError, type MockFile, mockLibraryLimits, sampleLibrary } from "../sessions";
import { currentView, getHistory, renderApp, showView } from "../test/app";
import { useFastClock } from "../test/fast-clock";
import { friends, missionId } from "../test/missions";
import { connectedState } from "../test/server";
import { createMockSource, useFakeClock } from "../test/sessions";
import { restoreRealTimers } from "../test/timers";
import { FileSign } from "./FileSign";
import { resetOpenFolders } from "./files-view";
import { MissionView } from "./MissionView";
import { ProjectPane } from "./ProjectPane";
import { undoRemovalTime } from "./UndoRemoval";

vi.mock("./FileSign", { spy: true });
vi.mock("./MissionView", { spy: true });

beforeEach(() => useFakeClock());
afterEach(() => {
  resetOpenFolders();
  restoreRealTimers();
});

type Mission = ReturnType<typeof friends>["mission"];
type Source = ReturnType<typeof sourceWith>;
type User = ReturnType<typeof renderApp>["user"];

const pairing = "pairing".padEnd(22, "_");
const maker = { thread: { id: pairing, title: "Pairing a phone" }, session: "pairing" };

function sourceWith(files?: readonly MockFile[], change: (mission: Mission) => void = () => {}) {
  const { sample, mission } = friends();
  if (files) mission.library = files;
  change(mission);
  return createMockSource(sample, { missions: [mission] });
}

async function open(source: Source = sourceWith(), desktop = {}) {
  localStorage.setItem(
    "whaleshark.project-panes",
    JSON.stringify({ [`local/${missionId}`]: { tab: "context", added: [] } }),
  );
  const app = renderApp({ source, desktop });
  act(() => showView({ kind: "mission", machine: "local", id: missionId }));
  await screen.findByRole("region", { name: "Conversation" });
  return { ...app, source };
}
const shown = async (source?: Source) => {
  const app = await open(source);
  await inPane().findByRole("button", { name: "View of the files" });
  return app;
};

const pane = () => screen.getByRole("complementary", { name: "Project pane" });
const inPane = () => within(pane());
const button = (name: string | RegExp) => inPane().getByRole("button", { name });
const tab = (name: string | RegExp) => inPane().getByRole("tab", { name });
const group = (name: "Pinned" | "Files") => within(inPane().getByRole("region", { name }));
const row = (name: string) =>
  group("Files").getByRole("button", { name: (label) => label.startsWith(`${name}, `) });
const names = (name: "Pinned" | "Files" = "Files") =>
  group(name)
    .queryAllByRole("listitem")
    .map((item) => within(item).getAllByRole("button")[0]!.getAttribute("aria-label")!)
    .map((label) => label.split(", ")[0]);
const focused = () => document.activeElement;
const focusedName = () => focused()?.getAttribute("aria-label")?.split(", ")[0];
const settle = () => act(async () => vi.advanceTimersByTime(50));

async function choose(user: User, opener: string | RegExp, name: string | RegExp) {
  await user.click(button(opener));
  await user.click(await screen.findByRole("menuitem", { name }));
}
const menuHasFocus = () =>
  vi.waitFor(() => expect(focused()?.closest('[role="menu"]')).toBeTruthy());
/** Presses the letter of an item of the open menu. */
async function key(user: User, letter: string) {
  await menuHasFocus();
  await user.keyboard(letter);
}
/**
 * Clicks an item of the open menu that opens a dialog. The opener gets the focus only at the end:
 * a browser removes the menu after the dialog has opened, so it would take the focus out of it.
 */
async function clickForDialog(
  user: User,
  item: string | RegExp,
  dialog: string,
  opener: HTMLElement,
) {
  await menuHasFocus();
  const focusBack = vi.fn();
  opener.addEventListener("focus", focusBack);
  await user.click(await screen.findByRole("menuitem", { name: item }));
  const opened = await screen.findByRole("dialog", { name: dialog });
  await vi.waitFor(() => expect(opened.contains(focused())).toBe(true));
  await vi.waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  expect(focusBack).not.toHaveBeenCalled();
  await user.keyboard("{Escape}");
  await vi.waitFor(() => expect(focused()).toBe(opener));
}
const addFiles = (...files: File[]) =>
  act(async () => {
    fireEvent.change(inPane().getByLabelText("Files to add"), { target: { files } });
  });
const text = (name: string, words = name) => new File([words], name);
const away = (source: Source) =>
  act(() =>
    source.missions!.sync({
      source: "server",
      state: { state: "disconnected", machine: "local", reason: "closed" } as never,
      machine: null,
      live: false,
      tooOld: false,
    }),
  );
const back = (source: Source) => act(() => source.missions!.sync({ source: "sample" }));

describe("the tab", () => {
  test("shows the rules, what is pinned, folders and files, with who added them", async () => {
    const { user } = await shown();
    expect(names("Pinned")).toEqual(["brief.md"]);
    expect(names()).toEqual(["Drinks", "cups.csv", "logo.png", "brief.md"]);
    expect(row("Drinks").getAttribute("aria-label")).toBe("Drinks, folder, 1 file");
    expect(row("cups.csv").getAttribute("aria-label")).toBe(
      "cups.csv, Pairing a phone, 29 bytes, Cup,Size, added 43m",
    );
    expect(row("brief.md").getAttribute("aria-label")).toMatch(/^brief\.md, pinned, 5\d bytes, #/);
    expect(inPane().getByText(/of 1 GiB used$/)).toBeTruthy();
    const card = button(/^Rules/);
    expect(card.textContent).not.toMatch(/[*_`#]/);
    await user.click(card);
    await vi.waitFor(() => expect(focused()).toBe(screen.getByRole("textbox", { name: "Rules" })));
    await user.keyboard("{Escape}");
    await vi.waitFor(() => expect(focused()).toBe(card));
  });

  test("a project without rules and files says what belongs here", async () => {
    const source = sourceWith([], ({ mission }) => (mission.rules = ""));
    const { user } = await shown(source);
    expect(button(/^Rules/).textContent).toContain("Write here how the project should work.");
    expect(inPane().getByText(/^Every thread can read the files/)).toBeTruthy();
    const input = inPane().getByLabelText<HTMLInputElement>("Files to add");
    const asked = vi.spyOn(input, "click");
    await user.click(inPane().getByText("Add files"));
    expect(asked).toHaveBeenCalledOnce();
    await addFiles(text("a.txt"));
    await waitFor(() => expect(names()).toEqual(["a.txt"]));
    expect(inPane().getByText("A file dropped here stays on top")).toBeTruthy();
  });

  test("words of others stay plain", async () => {
    await shown(sourceWith([{ path: "**a**\u202Ex.txt", content: "[here](https://a.b)" }]));
    expect(within(row("**a**\u202Ex.txt")).getByText("[here](https://a.b)")).toBeTruthy();
    expect(pane().querySelector('[data-hidden-character="U+202E"]')).toBeTruthy();
    expect(pane().querySelector("li a")).toBeNull();
  });

  test("an older server has no such tab, and shows Rules as before", async () => {
    const source = sourceWith();
    source.missions!.sync({
      source: "server",
      state: connectedState(1, "0.0.0", [missionsFeature]),
      machine: null,
      live: true,
      tooOld: false,
    });
    const { user } = await open(source);
    expect(inPane().queryByRole("tab", { name: "Context" })).toBeNull();
    expect(tab("Rules")).toBeTruthy();
    expect(tab(/^Threads/).getAttribute("aria-selected")).toBe("true");
    const more = inPane().queryByRole("button", { name: "Open a tab" });
    if (more) await user.click(more);
    expect(screen.queryByRole("menuitem", { name: "Context" })).toBeNull();
    back(source);
    expect(tab("Context").getAttribute("aria-selected")).toBe("true");
  });

  test("a list that cannot be read says why, and is read again", async () => {
    const source = sourceWith();
    const { call } = source.missions!;
    let fails = true;
    vi.spyOn(source.missions!, "call").mockImplementation(async (method, params) => {
      if (method === "missions.library" && fails) throw new MissionError("The disk is broken.");
      return call(method, params);
    });
    const { user } = await open(source);
    expect((await inPane().findByRole("alert")).textContent).toContain("The disk is broken.");
    fails = false;
    await user.click(button("Try again"));
    await waitFor(() => expect(names()).toHaveLength(4));
  });

  test("without a connection the last list stays, and nothing is opened or changed", async () => {
    const { user, source } = await shown();
    away(source);
    expect(inPane().getByText("Disconnected.")).toBeTruthy();
    expect(inPane().queryByRole("button", { name: "Add files" })).toBeNull();
    await user.click(row("cups.csv"));
    expect(screen.queryByRole("dialog")).toBeNull();
    row("cups.csv").focus();
    await user.keyboard("{Delete}{Shift>}{F10}{/Shift}");
    for (const name of ["Open", "Download", "Pin", "Remove"])
      expect((await screen.findByRole("menuitem", { name })).getAttribute("aria-disabled")).toBe(
        "true",
      );
    await user.keyboard("{Escape}");
    expect(names()).toHaveLength(4);
  });

  test("an archived project can be looked at, and not changed", async () => {
    const source = sourceWith(undefined, ({ mission }) => (mission.archivedAt = Date.now()));
    const { user } = await shown(source);
    expect(inPane().queryByRole("button", { name: "Add files" })).toBeNull();
    await user.pointer({ keys: "[MouseRight]", target: row("cups.csv") });
    const items = (await screen.findAllByRole("menuitem")).map((item) => item.textContent);
    expect(items).toEqual(["OpenO", "DownloadD", "Copy the textC", "Copy the path", "DetailsI"]);
    await key(user, "o");
    expect(await screen.findByRole("dialog", { name: "cups.csv" })).toBeTruthy();
    await user.keyboard("{Escape}");
    act(() => row("cups.csv").focus());
    await user.keyboard("{Delete}");
    expect(names()).toContain("cups.csv");
    await choose(user, "View of the files", "Removed files");
    expect(await inPane().findByRole("button", { name: /^old-plan\.txt/ })).toBeTruthy();
    expect(inPane().queryByRole("button", { name: /^Bring back/ })).toBeNull();
  });

  test("near a limit the line of the room warns and names it", async () => {
    const files = Array.from({ length: mockLibraryLimits.files * 0.9 }, (_, index) => ({
      path: `${index}.txt`,
      content: "x",
    }));
    const { user } = await shown(sourceWith(files));
    expect(inPane().getByText(/^450 of 500 files/).textContent).toContain("Nearly full");
    expect(pane().querySelector("[data-room]")!.getAttribute("data-room")).toBe("warning");
    await user.click(button("Room for files"));
    expect(await screen.findByText("One file can have at most 20 MiB.")).toBeTruthy();
  });
});

describe("reading", () => {
  test("several changes at once need one more read, and only a new row is drawn", async () => {
    const source = sourceWith();
    const calls = vi.spyOn(source.missions!, "call");
    const reads = () => calls.mock.calls.filter(([method]) => method === "missions.library").length;
    await shown(source);
    expect(reads()).toBe(1);
    vi.mocked(FileSign).mockClear();
    vi.mocked(MissionView).mockClear();
    await act(async () => {
      for (const words of ["a", "ab", "abc"])
        source.putFile(missionId, { path: "prices.txt", content: words, ...maker });
    });
    await waitFor(() => expect(row("prices.txt").getAttribute("aria-label")).toContain("3 bytes"));
    expect(reads()).toBeLessThanOrEqual(3);
    const drawn = vi.mocked(FileSign).mock.calls.map(([{ file }]) => file.entry.path);
    expect(new Set(drawn)).toEqual(new Set(["prices.txt"]));
    expect(MissionView).not.toHaveBeenCalled();
    expect(ProjectPane).toBeTruthy();
  });

  test("the list is there at once when the tab is opened again, and is not read again", async () => {
    const source = sourceWith();
    const calls = vi.spyOn(source.missions!, "call");
    const { user } = await shown(source);
    await user.click(tab(/^Threads/));
    calls.mockClear();
    await user.click(tab("Context"));
    expect(names()).toHaveLength(4);
    await settle();
    expect(calls).not.toHaveBeenCalled();
    await user.click(tab(/^Threads/));
    act(() => source.putFile(missionId, { path: "late.txt", content: "x" }));
    await settle();
    expect(calls).not.toHaveBeenCalled();
    await user.click(tab("Context"));
    await waitFor(() => expect(names()).toContain("late.txt"));
    expect(calls).toHaveBeenCalledOnce();
  });

  test("a list that was asked for before an answer does not bring the old state back", async () => {
    const source = sourceWith();
    const { user } = await shown(source);
    const { call } = source.missions!;
    const old = await call("missions.library", { id: missionId });
    let answer = () => {};
    vi.spyOn(source.missions!, "call").mockImplementation((method, params) =>
      method === "missions.library"
        ? new Promise((resolve) => (answer = () => resolve(old as never)))
        : call(method, params),
    );
    act(() => source.putFile(missionId, { path: "new.txt", content: "x" }));
    act(() => row("cups.csv").focus());
    await user.keyboard("{Delete}");
    await waitFor(() => expect(names()).not.toContain("cups.csv"));
    await act(async () => answer());
    expect(names()).not.toContain("cups.csv");
  });
});

describe("folders", () => {
  const deep: MockFile[] = [
    { path: "a" },
    { path: "a/b" },
    { path: "a/b/c" },
    { path: "a/b/c/tea.txt", content: "Tea", pinned: true },
    { path: "a/b/milk.txt", content: "Milk" },
    { path: "empty" },
  ];

  test("a press goes in, the path leads back, and the focus follows", async () => {
    const { user } = await shown(sourceWith(deep));
    act(() => row("a").focus());
    await user.keyboard("{Enter}");
    expect(names()).toEqual(["b"]);
    expect(focusedName()).toBe("b");
    await user.keyboard("{Enter}{Enter}");
    expect(names()).toEqual(["tea.txt"]);
    expect(inPane().queryByRole("region", { name: "Pinned" })).toBeNull();
    const path = within(inPane().getByRole("navigation", { name: "Folder" }));
    expect(path.getAllByRole("button").map((each) => each.textContent)).toEqual([
      "All files",
      "",
      "a",
      "b",
    ]);
    await user.click(path.getByRole("button", { name: "a" }));
    expect(names()).toEqual(["b"]);
    expect(focusedName()).toBe("b");
    await user.click(path.getByRole("button", { name: "All files" }));
    await user.click(row("empty"));
    expect(inPane().getByText("This folder is empty.")).toBeTruthy();
    expect(focused()).toBe(button("Add files"));
  });

  test("the open folder is kept when the tab is left, until it goes away", async () => {
    const { user, source } = await shown(sourceWith(deep));
    await user.click(row("a"));
    await user.click(row("b"));
    await user.click(row("c"));
    await user.click(tab(/^Threads/));
    await user.click(tab("Context"));
    expect(names()).toEqual(["tea.txt"]);
    const { entries } = await source.missions!.call("missions.library", { id: missionId });
    const c = entries.find(({ path }) => path === "a/b/c")!;
    await act(async () => {
      await source.missions!.call("missions.libraryRemove", {
        id: missionId,
        entry: c.id,
        removed: true,
      });
    });
    await waitFor(() => expect(names()).toEqual(["milk.txt"]));
  });

  test("a new folder is made with Enter, and words that are refused stay", async () => {
    const { user } = await shown();
    await choose(user, "Add files", "New folder");
    const field = () => inPane().getByRole("textbox", { name: "Name of the new folder" });
    await vi.waitFor(() => expect(focused()).toBe(field()));
    await user.keyboard("Drinks{Enter}");
    expect((await inPane().findByRole("alert")).textContent).toBe(
      "The project already has a folder “Drinks”.",
    );
    expect(field()).toHaveProperty("value", "Drinks");
    await user.keyboard("/hot{Enter}");
    expect(inPane().getByRole("alert").textContent).toContain("cannot have a “/”");
    await user.clear(field());
    await user.keyboard("Art{Enter}");
    await vi.waitFor(() => expect(focusedName()).toBe("Art"));
    expect(names().slice(0, 2)).toEqual(["Art", "Drinks"]);

    await choose(user, "Add files", "New folder");
    await user.type(field(), "Not this{Escape}");
    expect(inPane().queryByRole("textbox")).toBeNull();
    expect(names()).not.toContain("Not this");
    await choose(user, "Add files", "New folder");
    await user.type(field(), "Left");
    await user.click(tab("Context"));
    await waitFor(() => expect(names()).toContain("Left"));
  });
});

describe("finding", () => {
  test("words filter all folders, and Escape empties the field and then closes it", async () => {
    const { user } = await shown();
    await user.click(button("Search files"));
    const field = inPane().getByRole("searchbox", { name: "Search files" });
    await user.type(field, "drinks MENU");
    await waitFor(() => expect(names()).toEqual(["menu.txt"]));
    expect(row("menu.txt").getAttribute("aria-label")).toBe(
      "menu.txt, Drinks, 11 bytes, Tea, added 1d",
    );
    expect(inPane().queryByRole("region", { name: "Pinned" })).toBeNull();
    expect(inPane().queryByRole("button", { name: /^Rules/ })).toBeNull();
    await user.type(field, "x");
    expect(await inPane().findByText("No file fits.")).toBeTruthy();
    await user.keyboard("{Escape}");
    expect(field).toHaveProperty("value", "");
    await user.keyboard("{Escape}");
    expect(focused()).toBe(button("Search files"));
    expect(names()).toHaveLength(4);
  });

  test("the view chooses a kind and the order, and keeps only the order", async () => {
    const { user } = await shown();
    await user.click(button("View of the files"));
    const kinds = within((await screen.findAllByRole("group", { name: "Kind" }))[0]!);
    expect(kinds.getAllByRole("menuitemradio").map((item) => item.textContent)).toEqual([
      "All4",
      "Pictures1",
      "Documents3",
      "Web pages0",
      "Sound and film0",
      "Other0",
    ]);
    expect(kinds.getByRole("menuitemradio", { name: /^Other/ }).getAttribute("aria-disabled")).toBe(
      "true",
    );
    await user.click(kinds.getByRole("menuitemradio", { name: /^Pictures/ }));
    await user.click(screen.getByRole("menuitemradio", { name: "Name" }));
    await user.keyboard("{Escape}");
    expect(names()).toEqual(["logo.png"]);
    expect(button("View of the files, only Pictures").querySelector("[data-mark]")).toBeTruthy();
    expect(JSON.parse(localStorage.getItem("whaleshark.project-files")!)).toEqual({ sort: "name" });
    await user.click(tab(/^Threads/));
    await user.click(tab("Context"));
    expect(names()).toEqual(["Drinks", "brief.md", "cups.csv", "logo.png"]);
    await user.click(button("Sort by date added"));
    expect(names()).toEqual(["Drinks", "cups.csv", "logo.png", "brief.md"]);
  });
});

describe("adding", () => {
  test("files come from the dialog of the system, and a path that is taken asks once", async () => {
    const { user } = await shown();
    await addFiles(text("cups.csv", "new"), text("a.txt"));
    const question = within(
      await screen.findByRole("dialog", { name: "1 of these files is here already" }),
    );
    await vi.waitFor(() =>
      expect(focused()).toBe(question.getByRole("button", { name: "Replace" })),
    );
    expect(question.getByRole("button", { name: "Only add the others" })).toBeTruthy();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(names()).toContain("a.txt"));
    expect(row("cups.csv").getAttribute("aria-label")).toBe("cups.csv, 3 bytes, new, added now");
    expect(await inPane().findByText("Added 2 files.")).toBeTruthy();
  });

  test("a dropped folder goes into the open one, and does not open a project of its own", async () => {
    const droppedPath = vi.fn(() => "/code/site");
    const { user } = await open(sourceWith(), readDesktop({ platform: "linux", droppedPath }));
    await user.click(await inPane().findByRole("button", { name: /^Drinks, folder/ }));
    const file = {
      name: "logo.svg",
      isDirectory: false,
      file: (done: (file: File) => void) => done(text("logo.svg")),
    };
    const folder = (name: string, children: unknown[]) => ({
      name,
      isDirectory: true,
      createReader: () => ({
        readEntries: (done: (all: unknown[]) => void) => done(children.splice(0)),
      }),
    });
    const site = folder("site", [folder("img", [file]), folder(".git", [])]);
    const dataTransfer = {
      types: ["Files"],
      items: [{ kind: "file", webkitGetAsEntry: () => site }],
      files: [text("site")],
    };
    fireEvent.dragOver(row("menu.txt"), { dataTransfer });
    expect(inPane().getByText("Add to “Drinks”")).toBeTruthy();
    await act(async () => {
      expect(fireEvent.drop(row("menu.txt"), { dataTransfer })).toBe(false);
    });
    expect(inPane().queryByText("Add to “Drinks”")).toBeNull();
    await waitFor(() => expect(names()).toEqual(["site", "menu.txt"]));
    expect(
      await inPane().findByText("1 hidden file or folder of packages was left out."),
    ).toBeTruthy();
    expect(droppedPath).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
    await user.click(button("Dismiss"));
    expect(inPane().queryByText(/left out/)).toBeNull();
  });

  test("it goes on behind another tab and shows again, and Stop ends it", async () => {
    const source = sourceWith();
    const ends: (() => void)[] = [];
    const { upload } = source;
    source.upload = async (...args) => {
      await new Promise<void>((resolve) => ends.push(resolve));
      return upload(...args);
    };
    const { user } = await shown(source);
    await addFiles(text("a.txt"), text("b.txt"), text("c.txt"));
    expect(await inPane().findByText("Adding 1 of 3")).toBeTruthy();
    await user.click(tab(/^Threads/));
    await act(async () => ends[0]!());
    await waitFor(() => expect(ends).toHaveLength(2));
    await user.click(tab("Context"));
    expect(inPane().getByText("Adding 2 of 3")).toBeTruthy();
    expect(names()).toContain("a.txt");
    await user.click(button("Stop"));
    await act(async () => ends[1]!());
    await waitFor(() => expect(inPane().queryByText(/^Adding/)).toBeNull());
    expect(names()).toContain("a.txt");
    expect(names()).not.toContain("b.txt");
    expect(ends).toHaveLength(2);
  });

  test("a row dragged to the dashed place is pinned", async () => {
    await shown(sourceWith([{ path: "a.txt", content: "a" }]));
    const data = new Map<string, string>();
    const dataTransfer = {
      setData: (type: string, value: string) => data.set(type, value),
      getData: (type: string) => data.get(type) ?? "",
      get types() {
        return [...data.keys()];
      },
    };
    const place = inPane().getByRole("region", { name: "Pinned" });
    fireEvent.dragStart(row("a.txt").closest("li")!, { dataTransfer });
    fireEvent.dragOver(place, { dataTransfer });
    await act(async () => void fireEvent.drop(place, { dataTransfer }));
    await waitFor(() => expect(names("Pinned")).toEqual(["a.txt"]));
    expect(row("a.txt").getAttribute("aria-label")).toContain("pinned");
  });

  test("folders of the project are chosen in its own form", async () => {
    const { user } = await shown();
    const plus = button("Add files");
    await user.click(plus);
    await clickForDialog(user, /^Folders of the project/, "Project settings", plus);
  });
});

describe("a row", () => {
  test("the keys go over the pinned ones and the list, which is one stop for Tab", async () => {
    const { user } = await shown();
    const stops = () => pane().querySelectorAll('[data-file-row][tabindex="0"]');
    expect(stops()).toHaveLength(1);
    act(() => (stops()[0] as HTMLElement).focus());
    expect(focusedName()).toBe("brief.md");
    await user.keyboard("{ArrowDown}");
    expect(focusedName()).toBe("Drinks");
    await user.keyboard("{End}");
    expect(focusedName()).toBe("brief.md");
    await user.keyboard("{ArrowUp}{ArrowUp}");
    expect(focusedName()).toBe("cups.csv");
    expect(stops()).toHaveLength(1);
    await user.keyboard("{Home}");
    expect(focused()).toBe(group("Pinned").getAllByRole("button")[0]);
  });

  test("the menu opens with the dots and with keys, and its letters work", async () => {
    const { user } = await shown();
    await user.click(button("More for cups.csv"));
    await key(user, "p");
    await waitFor(() => expect(names("Pinned")).toEqual(["cups.csv", "brief.md"]));
    await vi.waitFor(() => expect(focusedName()).toBe("cups.csv"));
    await user.keyboard("{Shift>}{F10}{/Shift}");
    expect(await screen.findByRole("menuitem", { name: "Unpin" })).toBeTruthy();
    await key(user, "p");
    await waitFor(() => expect(names("Pinned")).toEqual(["brief.md"]));
    await user.keyboard("{Shift>}{F10}{/Shift}");
    await key(user, "c");
    await waitFor(async () =>
      expect(await navigator.clipboard.readText()).toBe("Cup,Size\nSmall,200\nLarge,350\n"),
    );
    await user.click(button("More for Drinks"));
    await user.click(await screen.findByRole("menuitem", { name: "Copy the path" }));
    expect(await navigator.clipboard.readText()).toBe("Drinks");
  });

  test.each([
    ["Open", "cups.csv"],
    ["Details", "cups.csv"],
    ["Details", "Drinks"],
  ])("%s of %s with the mouse puts the focus into the dialog", async (item, name) => {
    const { user } = await shown();
    await user.pointer({ keys: "[MouseRight]", target: row(name) });
    await clickForDialog(user, item, name, row(name));
    await user.click(button(`More for ${name}`));
    await clickForDialog(user, item, name, row(name));
  });

  test("a download says that it runs, and when it failed", async () => {
    const source = sourceWith();
    let end = (_: Awaited<ReturnType<typeof source.openMedia>>) => {};
    const save = vi.fn(async () => true);
    source.openMedia = vi.fn(() => new Promise<never>((resolve) => (end = resolve as never)));
    const { user } = await shown(source);
    const download = () => choose(user, "More for cups.csv", "Download");
    await download();
    expect(within(row("cups.csv")).getByText("Downloading…")).toBeTruthy();
    expect(source.openMedia).toHaveBeenCalledWith(
      { mission: missionId, file: expect.any(String) },
      "cups.csv",
      expect.any(String),
    );
    await act(async () => end({ ok: true, value: { url: "", close: () => {}, save } }));
    expect(save).toHaveBeenCalledOnce();
    expect(within(row("cups.csv")).queryByText("Downloading…")).toBeNull();
    await download();
    await act(async () => end(failed("The computer is busy.")));
    expect(within(row("cups.csv")).getByRole("alert").textContent).toBe("The computer is busy.");
  });

  test("the details name the thread, which opens beside the chat", async () => {
    const { user } = await shown();
    await user.click(button("More for cups.csv"));
    await key(user, "i");
    const details = within(await screen.findByRole("dialog", { name: "cups.csv" }));
    expect(details.getByText("All files")).toBeTruthy();
    await user.click(details.getByRole("button", { name: "Pairing a phone" }));
    expect(currentView(getHistory())).toMatchObject({ kind: "mission", thread: pairing });
  });

  test("the details of a folder count what is in it", async () => {
    const { user } = await shown();
    await user.click(button("More for Drinks"));
    await key(user, "i");
    const details = within(await screen.findByRole("dialog", { name: "Drinks" }));
    expect(details.getByText("1 file")).toBeTruthy();
    expect(details.getByText("11 bytes")).toBeTruthy();
    expect(details.getByText("You")).toBeTruthy();
  });
});

describe("looking", () => {
  const look = async (user: User, name: string) => {
    await user.click(row(name));
    const dialog = await screen.findByRole("dialog", { name });
    return within(within(dialog).getByRole("region", { name: "File" }));
  };

  test("a table is shown as in Files, with the choice for its source", async () => {
    const { user } = await shown();
    const dialog = await look(user, "cups.csv");
    expect(await dialog.findByRole("columnheader", { name: "Cup" })).toBeTruthy();
    await user.click(dialog.getByRole("button", { name: "Raw" }));
    expect(dialog.queryByRole("table")).toBeNull();
    expect(screen.getByRole("dialog").textContent).toContain("Small,200");
    await user.click(dialog.getByRole("button", { name: "Copy the text" }));
    expect(await navigator.clipboard.readText()).toBe("Cup,Size\nSmall,200\nLarge,350\n");
    await user.keyboard("{Escape}");
    await vi.waitFor(() => expect(focused()).toBe(row("cups.csv")));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("a picture, a page, a Markdown file and one that cannot be shown", async () => {
    const files: MockFile[] = [
      ...sampleLibrary(Date.now(), maker),
      { path: "page.html", content: "<h1>Hello</h1><script>steal()</script>" },
      { path: "a.zip", content: new Uint8Array([80, 75, 0, 255]) },
      { path: "not-a-text.md", content: new Uint8Array([255, 254, 0]) },
    ];
    const { user } = await shown(sourceWith(files));
    const picture = await (await look(user, "logo.png")).findByRole("img", { name: /logo/ });
    expect(picture.getAttribute("src")).toMatch(/^data:image\/png;base64,/);
    await user.keyboard("{Escape}");
    const page = await (await look(user, "page.html")).findByRole("region", { name: /page\.html/ });
    expect(page.querySelector("iframe")!.getAttribute("sandbox")).toBe("");
    expect(page.querySelector("iframe")!.srcdoc).not.toContain("steal");
    await user.keyboard("{Escape}");
    const brief = await look(user, "brief.md");
    expect(await brief.findByRole("heading", { name: "What the friends need" })).toBeTruthy();
    await user.keyboard("{Escape}");
    for (const name of ["a.zip", "not-a-text.md"]) {
      const none = await look(user, name);
      expect(await none.findByText("It cannot be shown here.")).toBeTruthy();
      expect(none.getAllByRole("button", { name: "Download" })).toHaveLength(2);
      await user.keyboard("{Escape}");
    }
  });

  test("of a long text only the first part is read", async () => {
    const source = sourceWith([{ path: "log.txt", content: "a line\n".repeat(200_000) }]);
    const read = vi.spyOn(source, "readMedia");
    const { user } = await shown(source);
    const dialog = await look(user, "log.txt");
    expect(await dialog.findByText(/^This is the first 1 MiB/)).toBeTruthy();
    expect(read).toHaveBeenCalledTimes((1024 * 1024) / mediaPageBytes);
    expect(dialog.queryByRole("button", { name: "Copy the text" })).toBeNull();
  });

  test("a file that cannot be read says so, and is read again", async () => {
    const source = sourceWith([{ path: "cups.csv", content: "Cup,Size\nSmall,200\n" }]);
    vi.spyOn(source, "readMedia").mockResolvedValueOnce(failed("The computer is busy."));
    const { user } = await shown(source);
    const dialog = await look(user, "cups.csv");
    expect((await dialog.findByRole("alert")).textContent).toBe("The computer is busy.");
    await user.click(dialog.getByRole("button", { name: "Try again" }));
    expect(await dialog.findByRole("table")).toBeTruthy();
  });

  test("the old one stays when it is replaced meanwhile, with a way to the new one", async () => {
    const { user, source } = await shown();
    const dialog = await look(user, "cups.csv");
    await dialog.findByRole("table");
    act(() => source.putFile(missionId, { path: "cups.csv", content: "New,Table\n1,2\n" }));
    expect(await dialog.findByText("This file was replaced by a newer one.")).toBeTruthy();
    expect(dialog.getByRole("columnheader", { name: "Cup" })).toBeTruthy();
    await user.click(dialog.getByRole("button", { name: "Open the new one" }));
    const newer = within(await screen.findByRole("dialog", { name: "cups.csv" }));
    expect(await newer.findByRole("columnheader", { name: "New" })).toBeTruthy();
  });
});

describe("removing", () => {
  test("asks nothing, moves the focus, and Undo brings a folder back with its files", async () => {
    const { user } = await shown();
    act(() => row("Drinks").focus());
    await user.keyboard("{Delete}");
    await waitFor(() => expect(names()).not.toContain("Drinks"));
    expect(focusedName()).toBe("cups.csv");
    expect(inPane().getByText(/^Removed/).textContent).toBe("Removed “Drinks” with 1 file.");
    await user.click(button("Undo"));
    await vi.waitFor(() => expect(focusedName()).toBe("Drinks"));
    expect(row("Drinks").getAttribute("aria-label")).toBe("Drinks, folder, 1 file");
    expect(inPane().queryByText(/^Removed/)).toBeNull();
  });

  test("the last row leaves the focus to the one before, and then to the plus", async () => {
    const files = [
      { path: "a.txt", content: "a", at: 2 },
      { path: "b.txt", content: "b", at: 1 },
    ];
    const { user } = await shown(sourceWith(files));
    act(() => row("b.txt").focus());
    await user.keyboard("{Delete}");
    await vi.waitFor(() => expect(focusedName()).toBe("a.txt"));
    await user.click(button("More for a.txt"));
    await user.click(await screen.findByRole("menuitem", { name: "Remove" }));
    await vi.waitFor(() => expect(focusedName()).toBe("Add files"));
  });

  test("the notice goes after 8 seconds, not counting the time with the pointer in it", async () => {
    const { user } = await shown();
    act(() => row("cups.csv").focus());
    useFastClock();
    await user.keyboard("{Delete}");
    const notice = await inPane().findByText(/^Removed/);
    fireEvent.pointerEnter(notice.parentElement!.parentElement!);
    await act(async () => vi.advanceTimersByTime(undoRemovalTime * 2));
    expect(button("Undo")).toBeTruthy();
    fireEvent.pointerLeave(notice.parentElement!.parentElement!);
    await act(async () => vi.advanceTimersByTime(undoRemovalTime + 100));
    expect(inPane().queryByRole("button", { name: "Undo" })).toBeNull();
  });
});

describe("removed files", () => {
  test("a file that is brought back there needs no Undo any more", async () => {
    const { user } = await shown();
    act(() => row("cups.csv").focus());
    await user.keyboard("{Delete}");
    expect(await inPane().findByRole("button", { name: "Undo" })).toBeTruthy();
    await openRemoved(user);
    expect(button("Undo")).toBeTruthy();
    await user.click(await inPane().findByRole("button", { name: "Bring back cups.csv" }));
    await waitFor(() => expect(inPane().queryByRole("button", { name: "Undo" })).toBeNull());
  });

  const openRemoved = (user: User) => choose(user, "View of the files", "Removed files");
  const list = () => within(inPane().getByRole("list", { name: "Removed files" }));
  const removed = () =>
    list()
      .getAllByRole("button", { name: /^Bring back/ })
      .map((each) => each.getAttribute("aria-label")!.replace("Bring back ", ""));

  test("says what went and when, opens a file, and brings it back", async () => {
    const files: MockFile[] = [
      ...sampleLibrary(Date.now(), maker),
      { path: "Drinks/old.txt", content: "Old", removedAt: Date.now() - 200 * 60_000 },
    ];
    const { user } = await shown(sourceWith(files));
    await openRemoved(user);
    await waitFor(() => expect(removed()).toEqual(["old-plan.txt", "old.txt"]));
    expect(focused()).toBe(button("All files"));
    const first = list().getByRole("button", { name: "old-plan.txt, Removed 1h ago, 14 bytes" });
    await user.click(first);
    const dialog = within(await screen.findByRole("dialog", { name: "old-plan.txt" }));
    expect(await dialog.findByText("Start in May.")).toBeTruthy();
    await user.keyboard("{Escape}");
    await vi.waitFor(() => expect(focused()).toBe(first));
    await user.click(button("Bring back old-plan.txt"));
    await waitFor(() => expect(removed()).toEqual(["old.txt"]));
    await vi.waitFor(() => expect(focused()).toBe(button("Bring back old.txt")));
    await user.click(button("Bring back old.txt"));
    expect(await inPane().findByText("Nothing was removed.")).toBeTruthy();
    expect(focused()).toBe(button("All files"));
    await user.click(button("All files"));
    expect(names()).toContain("old-plan.txt");
  });

  test("a path that is taken asks, and the other one can be brought back too", async () => {
    const { user, source } = await shown();
    act(() => source.putFile(missionId, { path: "cups.csv", content: "New" }));
    await waitFor(() => expect(row("cups.csv").getAttribute("aria-label")).toContain("3 bytes"));
    await openRemoved(user);
    expect(
      await inPane().findByRole("button", { name: "cups.csv, Replaced now, 29 bytes" }),
    ).toBeTruthy();
    await user.click(button("Bring back cups.csv"));
    const question = within(await screen.findByRole("dialog", { name: /^Replace what is there/ }));
    expect(question.getByText("The project already has a file “cups.csv”.")).toBeTruthy();
    await user.click(question.getByRole("button", { name: "Replace" }));
    expect(
      await inPane().findByRole("button", { name: "cups.csv, Replaced now, 3 bytes" }),
    ).toBeTruthy();
    await user.click(button("All files"));
    expect(row("cups.csv").getAttribute("aria-label")).toContain("Pairing a phone");
  });

  test("a second refusal stands at the row, as does a limit", async () => {
    const files: MockFile[] = [
      { path: "menu" },
      { path: "menu", content: "a file", removedAt: Date.now() - 1000 },
    ];
    const { user } = await shown(sourceWith(files));
    await openRemoved(user);
    await user.click(await inPane().findByRole("button", { name: "Bring back menu" }));
    await user.click(await screen.findByRole("button", { name: "Replace" }));
    expect((await list().findByRole("alert")).textContent).toBe(
      "The project already has a folder “menu”.",
    );
    expect(removed()).toEqual(["menu"]);
  });

  test("more pages come as the end comes near, and a change reads from the start", async () => {
    let atEnd = (_: boolean) => {};
    class Observer {
      constructor(report: (entries: unknown[]) => void) {
        this.report = report;
      }
      readonly report: (entries: unknown[]) => void;
      observe(element: Element) {
        if (element.classList.contains("h-px"))
          atEnd = (isIntersecting) => this.report([{ isIntersecting }]);
      }
      disconnect() {}
    }
    vi.stubGlobal("IntersectionObserver", Observer);
    onTestFinished(() => void vi.unstubAllGlobals());
    const files = Array.from({ length: 150 }, (_, index) => ({
      path: `${index}.txt`,
      content: "x",
      removedAt: Date.now() - (index + 1) * 1000,
    }));
    const { user, source } = await shown(sourceWith([{ path: "here", content: "x" }, ...files]));
    await openRemoved(user);
    await waitFor(() => expect(removed()).toHaveLength(100));
    await act(async () => atEnd(true));
    await waitFor(() => expect(removed()).toHaveLength(150));
    expect(new Set(removed()).size).toBe(150);
    act(() => source.putFile(missionId, { path: "here", content: "y" }));
    await waitFor(() => expect(removed()).toHaveLength(151));
    expect(removed()[0]).toBe("here");
  });
});
