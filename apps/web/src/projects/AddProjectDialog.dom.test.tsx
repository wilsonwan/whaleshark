import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, test } from "vite-plus/test";
import { createMockSource, type MockSource } from "../sessions/mock";
import {
  file,
  folder,
  link,
  repo,
  type FolderTree,
  type TreeEntry,
} from "../sessions/mock-folders";
import type { FolderListing, ListFolderParams, Outcome } from "../sessions/project-actions";
import { renderApp } from "../test/app";
import { openSettings } from "../shell/overlays";
import { project } from "../test/sessions";
import { loadingDelayMs, typedParent, typedPlace } from "./AddProjectDialog";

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

interface Deferred {
  params: ListFolderParams;
  resolve: () => void;
}

function gatedSource(source: MockSource) {
  const waiting: Deferred[] = [];
  const gated: MockSource = {
    ...source,
    listFolder: (params) =>
      new Promise<Outcome<FolderListing>>((resolve) => {
        waiting.push({ params, resolve: () => resolve(source.listFolder(params)) });
      }),
  };
  return { gated, waiting };
}

const dialog = () => screen.getByRole("dialog", { name: "Add project" });
const list = () => within(dialog()).getByRole("listbox");
const field = () => within(dialog()).getByLabelText<HTMLInputElement>("Folder");
const addButton = () => within(dialog()).getByRole("button", { name: "Add project" });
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
  await screen.findByRole("dialog", { name: "Add project" });
  await waitFor(() => expect(document.activeElement).toBe(list()));
}

async function openDialog(source: MockSource = testSource()) {
  const result = renderApp({ source });
  await result.user.click(screen.getByRole("button", { name: "Add project" }));
  await settled();
  await browsed("/home/u");
  await waitFor(() => expect(optionNames().length).toBeGreaterThan(0));
  return result;
}

async function openGated() {
  const { gated, waiting } = gatedSource(testSource());
  const result = renderApp({ source: gated });
  await result.user.click(screen.getByRole("button", { name: "Add project" }));
  await settled();
  await waitFor(() => expect(waiting).toHaveLength(1));
  act(() => waiting.shift()!.resolve());
  await browsed("/home/u");
  return { ...result, waiting };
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
  waitFor(() => expect(screen.queryByRole("dialog", { name: "Add project" })).toBeNull());

describe("opening and closing", () => {
  test("the sidebar button opens it on the home folder, and Cancel and Escape close it without adding, focus back on the button", async () => {
    const source = testSource();
    const { user } = renderApp({ source });
    const sidebarButton = screen.getByRole("button", { name: "Add project" });
    await user.click(sidebarButton);
    await settled();
    await browsed("/home/u");
    expect(field().value).toBe("");
    expect(within(dialog()).getByRole("switch", { name: "Show hidden" }).ariaChecked).toBe("false");

    await user.click(option(/^alpha/));
    await user.click(within(dialog()).getByRole("button", { name: "Cancel" }));
    await closed();

    await user.click(sidebarButton);
    await settled();
    await user.keyboard("{Escape}");
    await closed();
    await waitFor(() => expect(document.activeElement).toBe(sidebarButton));
    expect(source.getState()!.projects.map((entry) => entry.path)).toEqual(["/home/u/added"]);
  });

  test("from the Projects page it closes back there with focus on its button", async () => {
    const { user } = renderApp({ source: testSource() });
    act(() => openSettings("projects"));
    const projects = await screen.findByRole("dialog", { name: "Projects" });
    await user.click(within(projects).getByRole("button", { name: "Add project…" }));
    await settled();
    await browsed("/home/u");
    await user.click(within(dialog()).getByRole("button", { name: "Cancel" }));
    const again = await screen.findByRole("dialog", { name: "Projects" });
    await closed();
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(again).getByRole("button", { name: "Add project…" }),
      ),
    );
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
    await user.clear(field());
    await user.keyboard("/home/u/shortcut/inner{Enter}");
    await browsed("/home/u/beta/inner");
    expect(field().value).toBe("/home/u/beta/inner");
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

describe("while a listing is on its way", () => {
  test("the rows stay and the list says it is loading and a row picked meanwhile stays picked", async () => {
    const { user, waiting } = await openGated();
    await user.dblClick(option("beta"));
    expect(within(dialog()).getByRole("status").textContent).toBe("");
    await waitFor(() => expect(waiting).toHaveLength(1));
    expect(optionNames()).toContain("beta");
    await waitFor(() => expect(within(dialog()).getByRole("status").textContent).toBe("Loading…"), {
      timeout: loadingDelayMs + 1000,
    });
    expect(optionNames()).toContain("beta");
    await user.click(option(/^alpha/));
    expect(field().value).toBe("/home/u/alpha");
    act(() => waiting.shift()!.resolve());
    await browsed("/home/u/beta");
    expect(field().value).toBe("/home/u/alpha");
    await waitFor(() => expect(within(dialog()).getByRole("status").textContent).toBe(""));
  });
});

describe("adding", () => {
  test("the button is disabled when empty or on a project already added, and while adding nothing closes the dialog until it shows the Projects page with the new row", async () => {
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
    expect(screen.getByRole("dialog", { name: "Add project" })).toBeTruthy();

    await act(async () => release());
    const projects = await screen.findByRole("dialog", { name: "Projects" });
    await closed();
    const group = within(projects).getByRole("region", { name: "Projects" });
    expect(within(group).getByText("beta")).toBeTruthy();
    expect(within(group).getByText("/home/u/beta")).toBeTruthy();
    expect(source.getState()!.projects.map((entry) => entry.path)).toContain("/home/u/beta");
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
    await screen.findByRole("dialog", { name: "Projects" });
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
