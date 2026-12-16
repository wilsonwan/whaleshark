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
import { appFailures } from "../sessions/project-actions";
import { createServerSource } from "../sessions/server-source";
import { getOverlays } from "../shell/overlays";
import { renderApp } from "../test/app";
import { connectedState, fakeServer, onLocal } from "../test/server";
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
          many: folder(many(2500)),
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

async function openDialog(source: MockSource = testSource()) {
  const result = renderApp({ source });
  await result.user.click(screen.getByRole("button", { name: "Add project" }));
  await screen.findByRole("dialog", { name: "Add project" });
  await waitFor(() =>
    expect(list().getAttribute("aria-label")).toBe("Folders in /home/u on This server"),
  );
  await waitFor(() => expect(optionNames().length).toBeGreaterThan(0));
  return result;
}

async function browsed(path: string, machine = "This server") {
  await waitFor(() =>
    expect(list().getAttribute("aria-label")).toBe(`Folders in ${path} on ${machine}`),
  );
}

describe("opening", () => {
  test("the sidebar button opens it on the home folder, with focus in the list", async () => {
    const { user } = renderApp({ source: testSource() });
    const button = screen.getByRole("button", { name: "Add project" });
    await user.hover(button);
    const tooltip = await screen.findByText("Add project", { selector: ".floating-layer" });
    expect(tooltip.textContent).toBe("Add project");
    expect(button.querySelector("svg.lucide-folder-plus")).toBeTruthy();
    await user.click(button);
    await screen.findByRole("dialog", { name: "Add project" });
    await browsed("/home/u");
    await waitFor(() => expect(document.activeElement).toBe(list()));
    expect(field().value).toBe("");
    expect(within(dialog()).getByRole("switch", { name: "Show hidden" }).ariaChecked).toBe("false");
  });

  test("the Add project command opens it from the palette", async () => {
    const { user } = renderApp({ source: testSource() });
    await user.keyboard("{Control>}k{/Control}");
    const palette = await screen.findByRole("dialog", { name: "Command palette" });
    await waitFor(() => expect(document.activeElement).toBe(within(palette).getByRole("combobox")));
    await user.keyboard("add project{Enter}");
    await screen.findByRole("dialog", { name: "Add project" });
    await browsed("/home/u");
    await waitFor(() => expect(document.activeElement).toBe(list()));
    expect(getOverlays()).toMatchObject({ palette: false, addProject: "elsewhere" });
  });

  test("the Projects page's button opens it, and closing it shows the Projects page again", async () => {
    const { user } = renderApp({ source: testSource() });
    await user.keyboard("{Control>}k{/Control}");
    await screen.findByRole("dialog", { name: "Command palette" });
    await user.keyboard("open projects{Enter}");
    const projects = await screen.findByRole("dialog", { name: "Projects" });
    await user.click(within(projects).getByRole("button", { name: "Add project…" }));
    await screen.findByRole("dialog", { name: "Add project" });
    await browsed("/home/u");
    await waitFor(() => expect(document.activeElement).toBe(list()));
    await user.keyboard("{Escape}");
    await screen.findByRole("dialog", { name: "Projects" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Add project" })).toBeNull());
  });

  test("the Projects page's button sits above No projects when there are none", async () => {
    const { user } = renderApp({
      source: createMockSource({ projects: [], sessions: [], folders: testTree() }),
    });
    await user.keyboard("{Control>}k{/Control}");
    await screen.findByRole("dialog", { name: "Command palette" });
    await user.keyboard("open projects{Enter}");
    const projects = await screen.findByRole("dialog", { name: "Projects" });
    const none = within(projects).getByText("No projects");
    const button = within(projects).getByRole("button", { name: "Add project…" });
    expect(none.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
    await user.click(button);
    await screen.findByRole("dialog", { name: "Add project" });
  });

  test("Cancel and a click outside close it without adding anything", async () => {
    const source = testSource();
    const { user } = await openDialog(source);
    await user.click(option(/^alpha/));
    await user.click(within(dialog()).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Add project" })).toBeNull());
    expect(getOverlays().addProject).toBeNull();
    await user.click(screen.getByRole("button", { name: "Add project" }));
    await screen.findByRole("dialog", { name: "Add project" });
    expect(field().value).toBe("");
    await browsed("/home/u");
    const backdrop = document.querySelector<HTMLElement>(".bg-backdrop")!;
    await user.click(backdrop);
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Add project" })).toBeNull());
    expect(source.getState()!.projects.map((entry) => entry.path)).toEqual(["/home/u/added"]);
  });
});

describe("browsing", () => {
  test("rows show their names, marks and badges, sorted, without hidden folders", async () => {
    await openDialog();
    expect(optionNames()).toEqual([
      "added, already added",
      "alpha, Git repository",
      "beta",
      "empty",
      "locked, no access",
      "many",
      "shortcut, link",
    ]);
    const alpha = option(/^alpha/);
    expect(within(alpha).getByText("Git")).toBeTruthy();
    expect(within(option(/^added/)).getByText("Added")).toBeTruthy();
    const locked = option(/^locked/);
    expect(within(locked).getByText("No access")).toBeTruthy();
    expect(locked.getAttribute("aria-disabled")).toBe("true");
    expect(option(/^shortcut/).querySelector("svg.lucide-link-2")).toBeTruthy();
    expect(alpha.querySelector("svg.lucide-link-2")).toBeNull();
  });

  test("a click selects a row and fills the field; a disabled row cannot be selected", async () => {
    const { user } = await openDialog();
    await user.click(option(/^beta/));
    expect(field().value).toBe("/home/u/beta");
    expect(option(/^beta/).getAttribute("aria-selected")).toBe("true");
    expect(list().getAttribute("aria-activedescendant")).toBe(option(/^beta/).id);
    await user.click(option(/^locked/));
    expect(field().value).toBe("/home/u/beta");
    expect(option(/^locked/).getAttribute("aria-selected")).toBe("false");
    await user.dblClick(option(/^locked/));
    await browsed("/home/u");
  });

  test("the arrows, Home and End move the selection, skip disabled rows and do not wrap", async () => {
    const { user } = await openDialog();
    list().focus();
    await user.keyboard("{ArrowDown}");
    expect(field().value).toBe("/home/u/added");
    await user.keyboard("{ArrowUp}");
    expect(field().value).toBe("/home/u/added");
    await user.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}");
    expect(field().value).toBe("/home/u/many");
    await user.keyboard("{End}");
    expect(field().value).toBe("/home/u/shortcut");
    await user.keyboard("{ArrowDown}");
    expect(field().value).toBe("/home/u/shortcut");
    await user.keyboard("{Home}");
    expect(field().value).toBe("/home/u/added");
  });

  test("Enter and a double click browse a folder, and the field holds it", async () => {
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
  });

  test("browsing into a link shows the link's target by its real path", async () => {
    const { user } = await openDialog();
    await user.dblClick(option(/^shortcut/));
    await browsed("/home/u/beta");
    expect(field().value).toBe("/home/u/beta");
  });

  test("Up, Home, Backspace and Alt+Up work, and Up is disabled at /", async () => {
    const { user } = await openDialog();
    const up = within(dialog()).getByRole("button", { name: "Up" });
    await user.click(up);
    await browsed("/home");
    list().focus();
    await user.keyboard("{Backspace}");
    await browsed("/");
    await waitFor(() => expect(up.hasAttribute("disabled")).toBe(true));
    await user.click(within(dialog()).getByRole("button", { name: "Home" }));
    await browsed("/home/u");
    expect(up.hasAttribute("disabled")).toBe(false);
    list().focus();
    await user.keyboard("{Alt>}{ArrowUp}{/Alt}");
    await browsed("/home");
  });

  test("Show hidden lists the same folder again with hidden folders, or without", async () => {
    const { user } = await openDialog();
    const hidden = within(dialog()).getByRole("switch", { name: "Show hidden" });
    await user.click(hidden);
    await waitFor(() => expect(optionNames()).toContain(".hidden"));
    await browsed("/home/u");
    await user.click(hidden);
    await waitFor(() => expect(optionNames()).not.toContain(".hidden"));
  });

  test("a truncated listing shows 2,000 rows and says that not every folder is shown", async () => {
    const { user } = await openDialog();
    expect(within(dialog()).queryByText(/Not every folder here is shown/)).toBeNull();
    await user.dblClick(option("many"));
    await browsed("/home/u/many");
    expect(optionNames()).toHaveLength(2000);
    expect(within(dialog()).getByText(/Not every folder here is shown/).textContent).toContain(
      "Type a path",
    );
  });

  test("an empty folder says so, and that hidden folders are not shown", async () => {
    const { user } = await openDialog();
    await user.dblClick(option("empty"));
    await browsed("/home/u/empty");
    expect(
      within(dialog()).getByText("No folders here. Hidden folders are not shown."),
    ).toBeTruthy();
    await user.click(within(dialog()).getByRole("switch", { name: "Show hidden" }));
    await waitFor(() => expect(optionNames()).toEqual([".only-hidden"]));
    await user.dblClick(option(".only-hidden"));
    await browsed("/home/u/empty/.only-hidden");
    expect(within(dialog()).getByText("No folders here")).toBeTruthy();
  });

  test("a failed listing shows its message, keeps the field, and Up and Home still work", async () => {
    const { user } = await openDialog();
    await user.click(field());
    await user.keyboard("/home/u/beta/gone{Enter}");
    await waitFor(() =>
      expect(
        within(dialog()).getByText("The folder /home/u/beta/gone does not exist"),
      ).toBeTruthy(),
    );
    expect(optionNames()).toEqual([]);
    expect(field().value).toBe("/home/u/beta/gone");
    await user.click(within(dialog()).getByRole("button", { name: "Up" }));
    await browsed("/home/u/beta");
    expect(optionNames()).toEqual(["inner"]);
    await user.click(field());
    await user.clear(field());
    await user.keyboard("~/locked{Enter}");
    await waitFor(() =>
      expect(within(dialog()).getByText("You cannot list the folder /home/u/locked")).toBeTruthy(),
    );
    await user.click(within(dialog()).getByRole("button", { name: "Home" }));
    await browsed("/home/u");
  });

  test("while a listing is on its way the rows stay, and the list says it is loading", async () => {
    const { gated, waiting } = gatedSource(testSource());
    const { user } = renderApp({ source: gated });
    await user.click(screen.getByRole("button", { name: "Add project" }));
    await screen.findByRole("dialog", { name: "Add project" });
    await waitFor(() => expect(waiting).toHaveLength(1));
    act(() => waiting.shift()!.resolve());
    await browsed("/home/u");
    await user.dblClick(option("beta"));
    await waitFor(() => expect(waiting).toHaveLength(1));
    expect(optionNames()).toContain("beta");
    expect(within(dialog()).getByRole("status").textContent).toBe("");
    await waitFor(() => expect(within(dialog()).getByRole("status").textContent).toBe("Loading…"), {
      timeout: loadingDelayMs + 1000,
    });
    expect(optionNames()).toContain("beta");
    act(() => waiting.shift()!.resolve());
    await browsed("/home/u/beta");
    await waitFor(() => expect(within(dialog()).getByRole("status").textContent).toBe(""));
  });

  test("a reply for a folder already left is ignored", async () => {
    const { gated, waiting } = gatedSource(testSource());
    const { user } = renderApp({ source: gated });
    await user.click(screen.getByRole("button", { name: "Add project" }));
    await screen.findByRole("dialog", { name: "Add project" });
    await waitFor(() => expect(waiting).toHaveLength(1));
    act(() => waiting.shift()!.resolve());
    await browsed("/home/u");
    await user.dblClick(option("beta"));
    await user.click(within(dialog()).getByRole("button", { name: "Up" }));
    await waitFor(() => expect(waiting).toHaveLength(2));
    const [open, up] = waiting.splice(0, 2);
    expect(open!.params.path).toBe("/home/u/beta");
    expect(up!.params.path).toBe("/home");
    act(() => up!.resolve());
    await browsed("/home");
    await act(async () => open!.resolve());
    await browsed("/home");
    expect(optionNames()).toEqual(["u"]);
  });
});

describe("typing a path", () => {
  test("Enter in the field browses the typed folder, and the field then holds its real path", async () => {
    const { user } = await openDialog();
    await user.click(field());
    await user.keyboard("~/beta{Enter}");
    await browsed("/home/u/beta");
    expect(field().value).toBe("/home/u/beta");
    await user.clear(field());
    await user.keyboard("/home/u/shortcut/inner{Enter}");
    await browsed("/home/u/beta/inner");
    expect(field().value).toBe("/home/u/beta/inner");
  });

  test("the list follows a path as it is typed, picking the folder it names", async () => {
    const { user } = await openDialog();
    await user.click(field());
    await user.keyboard("~/beta/");
    await browsed("/home/u/beta");
    await user.keyboard("inner");
    await waitFor(() => expect(option(/^inner/).getAttribute("aria-selected")).toBe("true"));
    expect(list().getAttribute("aria-label")).toBe("Folders in /home/u/beta on This server");
    expect(field().value).toBe("~/beta/inner");
  });

  test("a folder picked from a typed path is scrolled into view", async () => {
    const scrolled: Element[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };
    try {
      const { user } = await openDialog();
      await user.click(field());
      await user.keyboard("~/many/f1900");
      await waitFor(() => expect(option("f1900").getAttribute("aria-selected")).toBe("true"));
      expect(scrolled).toContain(option("f1900"));
    } finally {
      Reflect.deleteProperty(Element.prototype, "scrollIntoView");
    }
  });

  test("a path that is not absolute is refused with the app's own words", async () => {
    const { user } = await openDialog();
    await user.click(field());
    await user.keyboard("beta{Enter}");
    await waitFor(() =>
      expect(
        within(dialog()).getByText("Type a full path: one that starts with / or ~"),
      ).toBeTruthy(),
    );
    expect(field().value).toBe("beta");
  });
});

describe("adding", () => {
  test("success closes the dialog and shows the Projects page with the new row", async () => {
    const source = testSource();
    const { user } = await openDialog(source);
    await user.click(option(/^alpha/));
    await user.click(addButton());
    const projects = await screen.findByRole("dialog", { name: "Projects" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Add project" })).toBeNull());
    const group = within(projects).getByRole("region", { name: "Projects" });
    expect(within(group).getByText("alpha")).toBeTruthy();
    expect(within(group).getByText("/home/u/alpha")).toBeTruthy();
    expect(source.getState()!.projects.map((entry) => entry.path)).toContain("/home/u/alpha");
    await waitFor(() => expect(getOverlays().reveal).toBeNull());
  });

  test("a typed path that was never browsed is checked by the source and added", async () => {
    const source = testSource();
    const { user } = await openDialog(source);
    await user.click(field());
    await user.keyboard("~/beta/inner/deep");
    await user.click(addButton());
    await screen.findByRole("dialog", { name: "Projects" });
    expect(source.getState()!.projects.at(-1)).toMatchObject({
      name: "deep",
      path: "/home/u/beta/inner/deep",
    });
  });

  test("a failure keeps the dialog open and announces its message, until the field changes", async () => {
    const { user } = await openDialog();
    await user.click(field());
    await user.keyboard("/home/u/file.txt");
    await user.click(addButton());
    const alert = await within(dialog()).findByRole("alert");
    await waitFor(() => expect(alert.textContent).toBe("/home/u/file.txt is not a folder"));
    expect(field().getAttribute("aria-describedby")).toBe(alert.id);
    await user.type(field(), "x");
    expect(alert.textContent).toBe("");
    expect(screen.getByRole("dialog", { name: "Add project" })).toBeTruthy();
  });

  test("the button is disabled when the field is empty, while adding, and on a project already added", async () => {
    const source = testSource();
    let release: () => void = () => {};
    const slow: MockSource = {
      ...source,
      addProject: (path) =>
        new Promise((resolve) => {
          release = () => resolve(source.addProject(path));
        }),
    };
    const { user } = await openDialog(slow);
    expect(addButton().hasAttribute("disabled")).toBe(true);
    await user.click(option(/^added/));
    expect(field().value).toBe("/home/u/added");
    expect(addButton().hasAttribute("disabled")).toBe(true);
    await user.click(option(/^beta/));
    expect(addButton().hasAttribute("disabled")).toBe(false);
    await user.click(addButton());
    expect(addButton().hasAttribute("disabled")).toBe(true);
    await act(async () => release());
    await screen.findByRole("dialog", { name: "Projects" });
  });

  test("a folder added meanwhile by someone else is refused with the source's message", async () => {
    const source = testSource();
    const { user } = await openDialog(source);
    await user.click(option(/^beta/));
    await act(async () => {
      await source.addProject("/home/u/beta");
    });
    await user.click(addButton());
    const alert = await within(dialog()).findByRole("alert");
    await waitFor(() => expect(alert.textContent).toBe("/home/u/beta is already the project beta"));
  });
});

async function openGated() {
  const { gated, waiting } = gatedSource(testSource());
  const result = renderApp({ source: gated });
  await result.user.click(screen.getByRole("button", { name: "Add project" }));
  await screen.findByRole("dialog", { name: "Add project" });
  await waitFor(() => expect(waiting).toHaveLength(1));
  act(() => waiting.shift()!.resolve());
  await browsed("/home/u");
  return { ...result, waiting };
}

describe("what the user does while a listing is on its way", () => {
  test("a late reply does not overwrite text typed meanwhile", async () => {
    const { user, waiting } = await openGated();
    await user.dblClick(option("beta"));
    await waitFor(() => expect(waiting).toHaveLength(1));
    await user.clear(field());
    await user.type(field(), "/srv/typed");
    act(() => waiting.shift()!.resolve());
    await browsed("/home/u/beta");
    expect(field().value).toBe("/srv/typed");
  });

  test("a late reply does not undo a row picked meanwhile", async () => {
    const { user, waiting } = await openGated();
    await user.dblClick(option("beta"));
    await waitFor(() => expect(waiting).toHaveLength(1));
    await user.click(option(/^alpha/));
    expect(field().value).toBe("/home/u/alpha");
    act(() => waiting.shift()!.resolve());
    await browsed("/home/u/beta");
    expect(field().value).toBe("/home/u/alpha");
  });

  test("Show hidden lists again the folder on its way, and fills the field as it would have", async () => {
    const { user, waiting } = await openGated();
    await user.dblClick(option("beta"));
    await waitFor(() => expect(waiting).toHaveLength(1));
    await user.click(within(dialog()).getByRole("switch", { name: "Show hidden" }));
    await waitFor(() => expect(waiting).toHaveLength(2));
    const [first, second] = waiting.splice(0, 2);
    expect(first!.params).toEqual({ path: "/home/u/beta", hidden: false });
    expect(second!.params).toEqual({ path: "/home/u/beta", hidden: true });
    act(() => second!.resolve());
    await browsed("/home/u/beta");
    expect(field().value).toBe("/home/u/beta");
    await act(async () => first!.resolve());
    await browsed("/home/u/beta");
  });
});

describe("closing", () => {
  test("closing returns focus to the sidebar button that opened it", async () => {
    const { user } = await openDialog();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Add project" })).toBeNull());
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Add project" })),
    );
  });

  test("closing returns focus to the Projects page button that opened it", async () => {
    const { user } = renderApp({ source: testSource() });
    await user.keyboard("{Control>}k{/Control}");
    await screen.findByRole("dialog", { name: "Command palette" });
    await user.keyboard("open projects{Enter}");
    const before = await screen.findByRole("dialog", { name: "Projects" });
    await user.click(within(before).getByRole("button", { name: "Add project…" }));
    await screen.findByRole("dialog", { name: "Add project" });
    await browsed("/home/u");
    await user.click(within(dialog()).getByRole("button", { name: "Cancel" }));
    const projects = await screen.findByRole("dialog", { name: "Projects" });
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(projects).getByRole("button", { name: "Add project…" }),
      ),
    );
  });

  test("while an add is on its way the dialog cannot be closed, and its outcome is shown", async () => {
    const source = testSource();
    let release: () => void = () => {};
    const slow: MockSource = {
      ...source,
      addProject: (path) =>
        new Promise((resolve) => {
          release = () => resolve(source.addProject(path));
        }),
    };
    const { user } = await openDialog(slow);
    await user.click(option(/^beta/));
    await user.click(addButton());
    const cancel = within(dialog()).getByRole("button", { name: "Cancel" });
    expect(cancel.hasAttribute("disabled")).toBe(true);
    await user.keyboard("{Escape}");
    await user.click(cancel);
    await user.click(within(dialog()).getByRole("button", { name: "Close" }));
    await user.click(document.querySelector<HTMLElement>(".bg-backdrop")!);
    expect(screen.getByRole("dialog", { name: "Add project" })).toBeTruthy();
    expect(getOverlays().addProject).toBe("elsewhere");
    await act(async () => release());
    const projects = await screen.findByRole("dialog", { name: "Projects" });
    expect(within(projects).getByText("/home/u/beta")).toBeTruthy();
  });
});

describe("long messages", () => {
  test("the add failure and the listing failure wrap long unbroken text", async () => {
    const long = "x".repeat(255);
    const { user } = await openDialog();
    await user.click(field());
    await user.keyboard(`/home/u/${long}{Enter}`);
    const listingFailure = await within(dialog()).findByText(
      `The folder /home/u/${long} does not exist`,
    );
    expect(listingFailure.className).toContain("[overflow-wrap:anywhere]");
    await user.click(addButton());
    const alert = await within(dialog()).findByRole("alert");
    await waitFor(() => expect(alert.textContent).toContain(long));
    expect(alert.className).toContain("[overflow-wrap:anywhere]");
  });
});

describe("when the app is not connected", () => {
  test("the dialog opens, a listing fails with the app's own message, and works once connected", async () => {
    const fake = fakeServer({ state: "not-running", connectedBefore: true, ...onLocal });
    const source = createServerSource(fake.server);
    const { user } = renderApp({ source });
    await waitFor(() =>
      expect(source.getConnection()).toMatchObject({ state: { state: "not-running" } }),
    );
    await user.click(
      within(screen.getByRole("complementary", { name: "Sidebar" })).getByRole("button", {
        name: "Add project",
      }),
    );
    await screen.findByRole("dialog", { name: "Add project" });
    await waitFor(() => expect(fake.waiting()).toContain("folders.list"));
    act(() => fake.replyTo("folders.list", { outcome: "failure", reason: "not_connected" }));
    expect(await within(dialog()).findByText(appFailures.not_connected)).toBeTruthy();
    await user.click(field());
    await user.keyboard("/srv/app");
    await user.click(addButton());
    await waitFor(() => expect(fake.waiting()).toContain("projects.add"));
    act(() => fake.replyTo("projects.add", { outcome: "failure", reason: "not_connected" }));
    const alert = await within(dialog()).findByRole("alert");
    await waitFor(() => expect(alert.textContent).toBe(appFailures.not_connected));

    act(() => fake.setState(connectedState(1)));
    await waitFor(() => expect(fake.waiting()).toContain("directory.subscribe"));
    act(() => fake.subscribed(1, { epoch: "e1", seq: 1, reset: true, entities: [] }));
    await user.click(within(dialog()).getByRole("button", { name: "Home" }));
    await waitFor(() => expect(fake.waiting()).toContain("folders.list"));
    act(() =>
      fake.replyTo("folders.list", {
        outcome: "result",
        connection: 1,
        result: {
          path: "/home/u",
          parent: "/home",
          home: "/home/u",
          entries: [{ name: "app", git: false, link: false, readable: true }],
          truncated: false,
        },
      }),
    );
    await browsed("/home/u", "This computer");
    expect(optionNames()).toEqual(["app"]);
  });
});

test("the parent of a typed path", () => {
  expect(typedParent("/")).toBeNull();
  expect(typedParent("/a")).toBe("/");
  expect(typedParent("/a/b/")).toBe("/a");
  expect(typedParent("~")).toBe("~/..");
  expect(typedParent("~/a")).toBe("~");
  expect(typedParent("~/a/b")).toBe("~/a");
  expect(typedParent("relative")).toBeNull();
});

test("where the list goes for a typed path", () => {
  expect(typedPlace("/")).toEqual({ folder: "/" });
  expect(typedPlace("/a/")).toEqual({ folder: "/a/" });
  expect(typedPlace("~")).toEqual({ folder: "~" });
  expect(typedPlace("/a")).toEqual({ folder: "/", pick: "a" });
  expect(typedPlace("~/a/b")).toEqual({ folder: "~/a", pick: "b" });
  expect(typedPlace("relative")).toBeNull();
});
