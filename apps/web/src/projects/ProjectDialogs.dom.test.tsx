import { writeSavedSetting } from "../saved-settings/store";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { ProjectRemoval } from "@whaleshark/protocol";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { deferred } from "../test/agents";
import { useFastClock } from "../test/fast-clock";
import { createMockSource, type MockSource } from "../sessions/mock";
import {
  file,
  folder,
  link,
  repo,
  type FolderTree,
  type TreeEntry,
} from "../sessions/mock-folders";
import { type ConnectionStatus, ok } from "../sessions";
import { currentView, getHistory, renderApp } from "../test/app";
import { connectedState } from "../test/server";
import { closeAddProject, openSettings } from "../shell/overlays";
import { project, session } from "../test/sessions";
import { getMemory } from "../new-session";
import { typedParent, typedPlace } from "./FolderDialog";

beforeEach(useFastClock);

function many(count: number): Record<string, TreeEntry> {
  const entries: Record<string, TreeEntry> = {};
  for (let index = 0; index < count; index++)
    entries[`f${String(index).padStart(4, "0")}`] = folder();
  return entries;
}

function testTree(): FolderTree {
  return {
    home: "/home/u",
    root: folder({
      home: folder({
        u: folder({
          alpha: repo({ src: folder() }),
          beta: folder({ inner: folder({ deep: folder() }) }),
          ".hidden": folder(),
          locked: folder({ secret: folder() }, true),
          shortcut: link("/home/u/beta"),
          added: folder(),
          empty: folder({ ".only-hidden": folder(), "notes.txt": file() }),
          many: folder(many(3)),
          "file.txt": file(),
        }),
      }),
    }),
  };
}

function testSource() {
  return createMockSource({
    projects: [project("p-added", "added", "/home/u/added")],
    sessions: [],
    folders: testTree(),
  });
}

const elsewhere = /^Look elsewhere on/;
const dialog = () => screen.getByRole("dialog", { name: elsewhere });
const addDialog = () => screen.getByRole("dialog", { name: "Add folder" });
const lookElsewhere = async (user: ReturnType<typeof renderApp>["user"]) => {
  const first = within(await screen.findByRole("dialog", { name: "Add folder" }));
  await user.click(first.getByRole("button", { name: elsewhere }));
};
const list = () => within(dialog()).getByRole("listbox");
const field = () => within(dialog()).getByLabelText<HTMLInputElement>("Folder");
const addButton = () => within(dialog()).getByRole("button", { name: "Add folder" });
const option = (name: string | RegExp) => within(list()).getByRole("option", { name });
const optionNames = () =>
  within(list())
    .queryAllByRole("option")
    .map((row) => row.getAttribute("aria-label"));

async function browsed(path: string, machine = "This server") {
  await waitFor(() =>
    expect(list().getAttribute("aria-label")).toBe(`Folders in ${path} on ${machine}`),
  );
}

async function settled() {
  await screen.findByRole("dialog", { name: elsewhere });
  await waitFor(() => expect(document.activeElement).toBe(list()));
}

async function openDialog(source: MockSource = testSource()) {
  const result = renderApp({ source });
  await result.user.click(screen.getByRole("button", { name: "Add folder" }));
  await lookElsewhere(result.user);
  await settled();
  await browsed("/home/u");
  await waitFor(() => expect(optionNames().length).toBeGreaterThan(0));
  return result;
}

function slowAdds(source: MockSource) {
  const releases: (() => void)[] = [];
  const slow: MockSource = {
    ...source,
    addProject: (path) =>
      new Promise((resolve) => {
        releases.push(() => resolve(source.addProject(path)));
      }),
  };
  return { slow, release: () => releases.shift()!() };
}

const closed = () =>
  waitFor(() => expect(screen.queryByRole("dialog", { name: elsewhere })).toBeNull());

describe("opening and closing", () => {
  test("it opens over Add folder on the home folder, and Cancel and Escape lead back there without adding", async () => {
    const source = testSource();
    const { user } = await openDialog(source);
    expect(field().value).toBe("");
    expect(within(dialog()).getByRole("switch", { name: "Show hidden" }).ariaChecked).toBe("false");
    await user.click(option(/^alpha/));
    await user.click(within(dialog()).getByRole("button", { name: "Cancel" }));
    await closed();
    expect(addDialog()).toBeTruthy();

    await lookElsewhere(user);
    await settled();
    await user.keyboard("{Escape}");
    await closed();
    expect(addDialog()).toBeTruthy();
    expect(source.getState()!.projects.map((entry) => entry.path)).toEqual(["/home/u/added"]);
  });
});

describe("browsing", () => {
  test("rows show their names and badges, sorted without hidden folders, and clicks, arrows, Home and End select rows, skipping disabled ones without wrapping", async () => {
    const { user } = await openDialog();
    expect(optionNames()).toEqual([
      "added, already added",
      "alpha, Git repository",
      "beta",
      "empty",
      "locked, no access",
      "many",
      "shortcut, link",
    ]);
    expect(within(option(/^alpha/)).getByText("Git")).toBeTruthy();
    expect(within(option(/^added/)).getByText("Added")).toBeTruthy();
    expect(within(option(/^locked/)).getByText("No access")).toBeTruthy();
    expect(option(/^locked/).getAttribute("aria-disabled")).toBe("true");

    await user.click(option(/^beta/));
    expect(field().value).toBe("/home/u/beta");
    expect(option(/^beta/).getAttribute("aria-selected")).toBe("true");
    expect(list().getAttribute("aria-activedescendant")).toBe(option(/^beta/).id);
    await user.click(option(/^locked/));
    expect(field().value).toBe("/home/u/beta");
    expect(option(/^locked/).getAttribute("aria-selected")).toBe("false");
    await user.dblClick(option(/^locked/));
    await browsed("/home/u");

    list().focus();
    await user.keyboard("{Home}{ArrowUp}");
    expect(field().value).toBe("/home/u/added");
    await user.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}");
    expect(field().value).toBe("/home/u/many");
    await user.keyboard("{End}{ArrowDown}");
    expect(field().value).toBe("/home/u/shortcut");
  });

  test("Enter, a double click, a link, Up, Home, Backspace and Alt+Up browse folders, and Up is disabled at /", async () => {
    const { user } = await openDialog();
    await user.click(option(/^beta/));
    await user.keyboard("{Enter}");
    await browsed("/home/u/beta");
    expect(field().value).toBe("/home/u/beta");
    expect(optionNames()).toEqual(["inner"]);
    await user.dblClick(option("inner"));
    await browsed("/home/u/beta/inner");
    expect(field().value).toBe("/home/u/beta/inner");
    expect(
      within(dialog()).getByText("This server · /home/u/beta/inner", { selector: "span" }),
    ).toBeTruthy();

    const up = within(dialog()).getByRole("button", { name: "Up" });
    const home = within(dialog()).getByRole("button", { name: "Home" });
    await user.click(home);
    await browsed("/home/u");
    await user.dblClick(option(/^shortcut/));
    await browsed("/home/u/beta");
    expect(field().value).toBe("/home/u/beta");
    await user.click(up);
    await browsed("/home/u");
    await user.click(up);
    await browsed("/home");
    list().focus();
    await user.keyboard("{Backspace}");
    await browsed("/");
    await waitFor(() => expect(up.hasAttribute("disabled")).toBe(true));
    await user.click(home);
    await browsed("/home/u");
    expect(up.hasAttribute("disabled")).toBe(false);
    list().focus();
    await user.keyboard("{Alt>}{ArrowUp}{/Alt}");
    await browsed("/home");
  });

  test("Show hidden lists the folder again with hidden folders, and an empty folder says what is not shown", async () => {
    const { user } = await openDialog();
    const hidden = within(dialog()).getByRole("switch", { name: "Show hidden" });
    await user.click(hidden);
    await waitFor(() => expect(optionNames()).toContain(".hidden"));
    await browsed("/home/u");
    await user.click(hidden);
    await waitFor(() => expect(optionNames()).not.toContain(".hidden"));

    await user.dblClick(option("empty"));
    await browsed("/home/u/empty");
    expect(
      within(dialog()).getByText("No folders here. Hidden folders are not shown."),
    ).toBeTruthy();
    await user.click(hidden);
    await waitFor(() => expect(optionNames()).toEqual([".only-hidden"]));
    await user.dblClick(option(".only-hidden"));
    await browsed("/home/u/empty/.only-hidden");
    expect(within(dialog()).getByText("No folders here")).toBeTruthy();
  });

  test("a truncated listing says that not every folder is shown, and a folder picked from a typed path is scrolled into view", async () => {
    const scrolled: Element[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };
    try {
      const source = testSource();
      const { user } = await openDialog({
        ...source,
        listFolder: async (params) => {
          const outcome = await source.listFolder(params);
          return outcome.ok && outcome.value.path === "/home/u/many"
            ? { ...outcome, value: { ...outcome.value, truncated: true } }
            : outcome;
        },
      });
      expect(within(dialog()).queryByText(/Not every folder here is shown/)).toBeNull();
      await user.dblClick(option("many"));
      await browsed("/home/u/many");
      expect(optionNames()).toEqual(["f0000", "f0001", "f0002"]);
      expect(within(dialog()).getByText(/Not every folder here is shown/).textContent).toContain(
        "Type a path",
      );
      await user.clear(field());
      await user.keyboard("~/many/f0001");
      await waitFor(() => expect(option("f0001").getAttribute("aria-selected")).toBe("true"));
      await waitFor(() => expect(scrolled).toContain(option("f0001")));
    } finally {
      Reflect.deleteProperty(Element.prototype, "scrollIntoView");
    }
  });
});

function controllableSource(source: MockSource) {
  const online: ConnectionStatus = {
    source: "server",
    state: connectedState(1),
    machine: "local",
    live: true,
    tooOld: false,
  };
  let connection = online;
  const listeners = new Set<() => void>();
  const scoped: MockSource = {
    ...source,
    machineId: "local",
    routeKey: "local/1",
    forMachine: () => scoped,
    getConnection: () => connection,
    subscribeConnection: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  return {
    scoped,
    setConnected(connected: boolean) {
      connection = connected
        ? online
        : {
            source: "server",
            state: {
              state: "unavailable",
              socket: "",
              machine: "local",
              connectedBefore: true,
              message: "Gone",
            },
            machine: "local",
            live: false,
            tooOld: false,
          };
      for (const listener of listeners) listener();
    },
  };
}

describe("typing a path", () => {
  test("the list follows a path as it is typed, and Enter browses it and holds its real path", async () => {
    const { user } = await openDialog();
    await user.click(field());
    await user.keyboard("~/beta/");
    await browsed("/home/u/beta");
    await user.keyboard("inner");
    await waitFor(() => expect(option(/^inner/).getAttribute("aria-selected")).toBe("true"));
    expect(list().getAttribute("aria-label")).toBe("Folders in /home/u/beta on This server");
    expect(field().value).toBe("~/beta/inner");

    await user.clear(field());
    await user.keyboard("~/beta{Enter}");
    await browsed("/home/u/beta");
    expect(field().value).toBe("/home/u/beta");
  });

  test("the followed path follows a connection change during the typing delay, does not browse while disconnected, and stops after the dialog closes", async () => {
    const control = controllableSource(testSource());
    const { user } = renderApp({ source: control.scoped });
    await user.click(screen.getByRole("button", { name: "Add folder" }));
    await lookElsewhere(user);
    await browsed("/home/u", "local");
    const listing = vi.spyOn(control.scoped, "listFolder");
    const advance = (ms: number) =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
        await Promise.resolve();
        await Promise.resolve();
      });
    act(() => control.setConnected(false));
    fireEvent.change(field(), { target: { value: "~/beta/" } });
    act(() => control.setConnected(true));
    await advance(300);
    expect(list().getAttribute("aria-label")).toBe("Folders in /home/u/beta on local");

    fireEvent.click(within(dialog()).getByRole("button", { name: "Home" }));
    await advance(0);
    fireEvent.change(field(), { target: { value: "/home/u/alpha/" } });
    act(() => control.setConnected(false));
    listing.mockClear();
    await advance(300);
    expect(listing).not.toHaveBeenCalled();
    expect(list().getAttribute("aria-busy")).toBe("false");
    expect(list().getAttribute("aria-label")).toBe("Folders in /home/u on local");

    act(() => control.setConnected(true));
    await advance(300);
    expect(list().getAttribute("aria-label")).toBe("Folders in /home/u/alpha on local");

    listing.mockClear();
    fireEvent.change(field(), { target: { value: "~/beta/inner" } });
    act(() => closeAddProject());
    await advance(300);
    expect(listing).not.toHaveBeenCalled();
  });

  test("a failed listing shows its message and keeps the field while Up still works, and a relative path is refused", async () => {
    const { user } = await openDialog();
    await user.click(field());
    await user.keyboard("/home/u/beta/gone{Enter}");
    expect(
      await within(dialog()).findByText("The folder /home/u/beta/gone does not exist"),
    ).toBeTruthy();
    expect(optionNames()).toEqual([]);
    expect(field().value).toBe("/home/u/beta/gone");
    await user.click(within(dialog()).getByRole("button", { name: "Up" }));
    await browsed("/home/u/beta");
    expect(optionNames()).toEqual(["inner"]);

    await user.clear(field());
    await user.keyboard("beta{Enter}");
    expect(
      await within(dialog()).findByText("Type a full path: one that starts with / or ~"),
    ).toBeTruthy();
    expect(field().value).toBe("beta");
  });
});

describe("adding", () => {
  test("the button is disabled when empty or on a project already added, and while adding nothing closes the dialog until a new session there is open", async () => {
    const source = testSource();
    const { slow, release } = slowAdds(source);
    const { user } = await openDialog(slow);
    expect(addButton().hasAttribute("disabled")).toBe(true);
    await user.click(option(/^added/));
    expect(field().value).toBe("/home/u/added");
    expect(addButton().hasAttribute("disabled")).toBe(true);
    await user.click(option(/^beta/));
    expect(addButton().hasAttribute("disabled")).toBe(false);
    await user.click(addButton());
    expect(addButton().hasAttribute("disabled")).toBe(true);
    const cancel = within(dialog()).getByRole("button", { name: "Cancel" });
    expect(cancel.hasAttribute("disabled")).toBe(true);
    await user.keyboard("{Escape}");
    await user.click(cancel);
    await user.click(within(dialog()).getByRole("button", { name: "Close" }));
    await user.click(document.querySelector<HTMLElement>(".bg-backdrop")!);
    expect(dialog()).toBeTruthy();

    await act(async () => release());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(currentView(getHistory())).toEqual({ kind: "new" });
    const added = source.getState()!.projects.find((entry) => entry.path === "/home/u/beta")!;
    expect(getMemory().project).toBe(added.id);
  });

  test("a failure keeps the dialog open and announces the source's message until the field changes, and a typed path never browsed is added", async () => {
    const source = testSource();
    const { user } = await openDialog(source);
    await user.click(field());
    await user.keyboard("/home/u/file.txt");
    await user.click(addButton());
    const alert = await within(dialog()).findByRole("alert");
    await waitFor(() => expect(alert.textContent).toBe("/home/u/file.txt is not a folder"));
    expect(field().getAttribute("aria-describedby")).toBe(alert.id);
    await user.type(field(), "x");
    expect(alert.textContent).toBe("");

    await user.clear(field());
    await user.keyboard("~/beta/inner/deep");
    await user.click(addButton());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(source.getState()!.projects.at(-1)).toMatchObject({
      name: "deep",
      path: "/home/u/beta/inner/deep",
    });
  });
});

test("a typed path's parent and the place the list goes for it", () => {
  expect(typedParent("/")).toBeNull();
  expect(typedParent("/a/b/")).toBe("/a");
  expect(typedParent("~")).toBe("~/..");
  expect(typedParent("~/a")).toBe("~");
  expect(typedParent("relative")).toBeNull();
  expect(typedPlace("/a/")).toEqual({ folder: "/a/" });
  expect(typedPlace("~")).toEqual({ folder: "~" });
  expect(typedPlace("/a")).toEqual({ folder: "/", pick: "a" });
  expect(typedPlace("~/a/b")).toEqual({ folder: "~/a", pick: "b" });
  expect(typedPlace("relative")).toBeNull();
});

describe("removing a project", () => {
  const removal: ProjectRemoval = {
    sessions: 3,
    running: 1,
    terminals: 2,
    automations: 1,
    variables: 1,
    worktrees: 1,
    kept: { count: 1, listed: [{ folder: "/code/alpha-worktrees/fix", branch: "fix" }] },
  };

  function start() {
    const source = createMockSource({
      projects: [project("a", "Alpha", "/code/alpha"), project("b", "Beta", "/code/beta")],
      sessions: [
        session("1", { project: "a", title: "Alpha work" }),
        session("2", { project: "b", title: "Beta work" }),
      ],
    });
    const counts = vi.spyOn(source, "projectRemoval").mockResolvedValue(ok(removal));
    const remove = vi.spyOn(source, "removeProject");
    return { counts, remove, ...renderApp({ source }), source };
  }

  async function openFromSettings(user: ReturnType<typeof renderApp>["user"]) {
    act(() => openSettings("projects"));
    const projects = await screen.findByRole("dialog", { name: "Folders" });
    await user.click(within(projects).getByRole("button", { name: "Actions for Alpha" }));
    await user.click(await screen.findByRole("menuitem", { name: "Remove folder…" }));
    return screen.findByRole("dialog", { name: 'Remove "Alpha"?' });
  }

  afterEach(() => act(() => writeSavedSetting("sidebar.grouping", "none")));

  test("a session arriving during the final count needs another click", async () => {
    const { user, source, counts, remove } = start();
    const dialog = within(await openFromSettings(user));
    await dialog.findByText(/3 sessions will be deleted/);
    const preview = deferred<void>();
    counts.mockReturnValueOnce(preview.promise.then(() => ok(removal)));
    await user.click(dialog.getByRole("button", { name: "Remove folder" }));
    counts.mockResolvedValue(ok({ ...removal, sessions: 4 }));
    act(() => source.put({ sessions: [session("3", { project: "a" })] }));
    await act(async () => preview.resolve());
    expect(remove).not.toHaveBeenCalled();
    expect(await dialog.findByText(/4 sessions will be deleted/)).toBeTruthy();
  });

  test("the Projects page offers it and lists what goes, Cancel keeps it, and removing from the sidebar heading closes the open session with a notice", async () => {
    const { user, remove } = start();
    act(() => writeSavedSetting("sidebar.grouping", "project"));
    await user.click(await screen.findByRole("button", { name: /^Alpha work/ }));
    let dialog = await openFromSettings(user);
    expect(within(dialog).getByText(/The folder on disk is not changed/).textContent).toBe(
      "The folder on disk is not changed: /code/alpha",
    );
    const list = await within(dialog).findByRole("list", {
      name: "What the removal stops and deletes",
    });
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual([
      "3 sessions will be deleted, archived ones included",
      "1 running agent will be stopped",
      "2 open terminals will be closed",
      "1 automation will be removed",
      "1 saved variable will be deleted",
      "1 worktree will be removed",
    ]);
    expect(
      within(dialog).getByText("1 worktree will be kept on disk because it has unsaved work:"),
    ).toBeTruthy();
    expect(within(dialog).getByText("/code/alpha-worktrees/fix")).toBeTruthy();
    expect(within(dialog).queryByRole("textbox")).toBeNull();
    expect(within(dialog).queryByRole("checkbox")).toBeNull();
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: 'Remove "Alpha"?' })).toBeNull(),
    );
    expect(remove).not.toHaveBeenCalled();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Folders" })).toBeNull());

    await user.click(screen.getByRole("button", { name: "Actions for Alpha" }));
    await user.click(await screen.findByRole("menuitem", { name: "Remove folder…" }));
    dialog = await screen.findByRole("dialog", { name: 'Remove "Alpha"?' });
    await within(dialog).findByRole("list", { name: "What the removal stops and deletes" });
    await user.click(within(dialog).getByRole("button", { name: "Remove folder" }));
    await waitFor(() => expect(remove).toHaveBeenCalledExactlyOnceWith("a", removal.sessions));
    expect(await screen.findByText("The folder Alpha was removed from Whaleshark")).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: 'Remove "Alpha"?' })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Alpha work/ })).toBeNull();
    act(() => openSettings("projects"));
    const projects = await screen.findByRole("dialog", { name: "Folders" });
    expect(within(projects).queryByText("Alpha")).toBeNull();
    expect(within(projects).getByText("Beta")).toBeTruthy();
  });
});
