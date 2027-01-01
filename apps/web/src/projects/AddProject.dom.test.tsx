import { handledShortcut } from "../test/keys";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import type { ListedRepository } from "@whaleshark/protocol";
import { getMemory } from "../new-session";
import { writeSavedSetting } from "../saved-settings";
import { failed, ok } from "../sessions";
import { closeAddProject, getOverlays, openAddProject, openSettings } from "../shell";
import {
  createMockSource,
  currentView,
  file,
  folder,
  getHistory,
  type FolderTree,
  type MockOptions,
  renderApp,
  repo,
} from "../test/app";
import { useFastClock } from "../test/fast-clock";
import { windowsTreeWith } from "../test/folders";
import { connectedState, fakeServer, result, sourceOf } from "../test/server";
import { onComputer, project } from "../test/sessions";
import { fakeSignIn, signInFrom } from "../test/sign-in";
import { restoreRealTimers } from "../test/timers";
import { freeNameDelayMs } from "./make-folder";
import { lookupDelayMs } from "./repository-lookup";

const dialog = () => screen.getByRole("dialog", { name: "Add folder" });
const form = () => within(dialog());
const field = () => form().getByLabelText<HTMLInputElement>("A folder, or owner/name on GitHub");
const type = (value: string) => fireEvent.change(field(), { target: { value } });
const enter = () => fireEvent.keyDown(field(), { key: "Enter" });
const click = (element: HTMLElement) => act(async () => void fireEvent.click(element));
const row = (name: string | RegExp) => form().getByRole<HTMLButtonElement>("button", { name });
const rowsOf = (list: string) =>
  within(form().getByRole("list", { name: list }))
    .getAllByRole("button")
    .map((one) => one.textContent);
const noList = (name: string) => expect(form().queryByRole("list", { name })).toBeNull();
const detail = (button: HTMLElement) =>
  document.getElementById(button.getAttribute("aria-describedby") ?? "")?.textContent;
const wait = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

const holdTime = () => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

afterEach(() => {
  restoreRealTimers();
});

const repository = (name: string, more: Partial<ListedRepository> = {}): ListedRepository => ({
  owner: "ada",
  name,
  private: false,
  description: "",
  ...more,
});

const home = (): FolderTree => ({
  home: "/home/u",
  root: folder({
    home: folder({
      u: folder({
        code: folder({ atlas: folder({ "CLAUDE.md": file() }), plain: folder() }),
        projects: folder({ recipes: folder(), tide: repo() }),
      }),
    }),
  }),
});

async function open(
  { folders = home(), ...options }: MockOptions & { folders?: FolderTree } = {},
  projects: ReturnType<typeof project>[] = [],
) {
  const source = createMockSource({ projects, sessions: [], folders }, options);
  const start = vi.spyOn(source, "startClone");
  const lookUp = vi.spyOn(source, "readRepository");
  holdTime();
  renderApp({ source });
  await act(async () => openAddProject());
  return { source, start, lookUp };
}

describe("without typing", () => {
  test("shows where agents worked before, then the usual folder, then Look elsewhere", async () => {
    await open();
    const headings = form().getAllByRole("heading", { level: 3 });
    expect(headings.map(({ textContent }) => textContent)).toEqual([
      "Agents worked here before",
      "~/projects",
    ]);
    expect(rowsOf("Agents worked here before")).toEqual(["atlas"]);
    expect(rowsOf("~/projects")).toEqual(["recipes", "tide"]);
    expect(rowsOf("More places")).toEqual(["Look elsewhere on This server", "New folder"]);
  });

  test("leaves out what is a project, and a group with nothing in it", async () => {
    await open({}, [project("p1", "atlas", "/home/u/code/atlas")]);
    noList("Agents worked here before");
  });

  test("shows the first of many and all on request", async () => {
    const many = Object.fromEntries(
      Array.from({ length: 8 }, (_, index) => [`app-${index}`, folder()]),
    );
    await open({
      folders: { home: "/u", root: folder({ u: folder({ projects: folder(many) }) }) },
    });
    expect(rowsOf("~/projects")).toHaveLength(5);
    await click(row("Show all 8"));
    expect(rowsOf("~/projects")).toHaveLength(8);
  });

  test("lists the Git folders in Windows, and one press adds one", async () => {
    const { source } = await open({ folders: windowsTreeWith([], ["shop"]) });
    await wait(0);
    expect(rowsOf("In Windows")).toEqual(["shop"]);
    await click(row("shop"));
    expect(source.getState()!.projects).toMatchObject([
      { path: "/mnt/c/Users/ada/source/repos/shop" },
    ]);
  });
});

describe("a folder", () => {
  test("with nothing to trust is one press away from a new session there", async () => {
    const { source } = await open();
    await click(row("recipes"));
    const added = source.getState()!.projects[0]!;
    expect(added).toMatchObject({ path: "/home/u/projects/recipes", trust: "ask" });
    expect(getMemory().project).toBe(added.id);
    expect(currentView(getHistory())).toEqual({ kind: "new" });
    expect(getOverlays()).toMatchObject({ addProject: null, settings: null });
  });

  test.each([
    ["Trust", "trusted"],
    ["Don't trust", "untrusted"],
  ])("that holds something to trust asks first, and %s goes on", async (answer, trust) => {
    const { source } = await open();
    await click(row("atlas"));
    const question = within(screen.getByRole("dialog", { name: "Trust this folder?" }));
    expect(question.getByText("/home/u/code/atlas")).toBeTruthy();
    expect(getOverlays().addProject).not.toBeNull();
    await click(question.getByRole("button", { name: answer }));
    expect(source.getState()!.projects[0]!.trust).toBe(trust);
    expect(getMemory().project).toBe(source.getState()!.projects[0]!.id);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("waits for the project to be listed before the new session chooses it", async () => {
    const { source } = await open({}, [project("p1", "other", "/other")]);
    const added = project("p2", "recipes", "/home/u/projects/recipes");
    vi.spyOn(source, "addProject").mockResolvedValue({ ok: true, value: added });
    await click(row("recipes"));
    expect(dialog()).toBeTruthy();
    await act(async () => source.put({ projects: [added] }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(getMemory().project).toBe("p2");
  });

  test("that cannot be added says why, until the text changes", async () => {
    const { source } = await open();
    vi.spyOn(source, "addProject").mockResolvedValue(failed("The disk is full"));
    await click(row("recipes"));
    expect(form().getByRole("alert").textContent).toBe("The disk is full");
    type("r");
    expect(form().getByRole("alert").textContent).toBe("");
  });

  test("an archived pin is absent from recent folders and matches by name or path", async () => {
    writeSavedSetting("sidebar.pinnedFolders", ["project:atlas"]);
    const atlas = project("atlas", "atlas", "/home/u/code/atlas");
    const { source } = await open({}, [{ ...atlas, archived: true }]);
    noList("Agents worked here before");
    type("atlas");
    noList("Folders");
    type("~/code/atl");
    await wait(300);
    noList("Folders");
    act(() => source.put({ projects: [atlas] }));
    expect(rowsOf("Folders")).toEqual(["atlas"]);
  });

  test("a pinned path match comes before twenty name matches", async () => {
    writeSavedSetting("sidebar.pinnedFolders", ["project:atlas"]);
    await open({}, [
      project("atlas", "atlas", "/work/atlas"),
      ...Array.from({ length: 20 }, (_, i) => project("w" + i, "workshop" + i)),
    ]);
    type("work");
    const folders = rowsOf("Folders");
    expect(folders).toHaveLength(20);
    expect(folders[0]).toBe("atlas");
  });

  test("is found by its name, also one that is a project already", async () => {
    await open({}, [project("p1", "recipes-old", "/old/recipes")]);
    type("recip");
    expect(rowsOf("Folders")).toEqual(["recipes", "recipes-old"]);
    await click(row("recipes-old"));
    expect(getMemory().project).toBe("p1");
    expect(currentView(getHistory())).toEqual({ kind: "new" });
  });

  test("is found by its path once the typing pauses, the one it names first", async () => {
    const { source } = await open();
    const list = vi.spyOn(source, "listFolder");
    type("~/pro");
    type("~/projects/t");
    expect(list).not.toHaveBeenCalled();
    await wait(300);
    expect(list).toHaveBeenCalledExactlyOnceWith({ path: "~/projects", hidden: false });
    expect(rowsOf("Folders")).toEqual(["tide"]);
    handledShortcut(field(), "Enter", { ctrlKey: true, shiftKey: true });
    expect(source.getState()!.projects).toHaveLength(0);
    await act(async () => enter());
    expect(source.getState()!.projects).toMatchObject([{ path: "/home/u/projects/tide" }]);
  });

  test("that does not exist can be made in the usual folder", async () => {
    const { source } = await open();
    type("lighthouse");
    await click(row("Make a new folder lighthouse"));
    expect(source.getState()!.projects).toMatchObject([
      { path: "/home/u/projects/lighthouse", trust: "trusted" },
    ]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("whose name is taken is offered with a number once that is known, below the one that is there", async () => {
    const { source } = await open();
    const ask = vi.spyOn(source, "freeName");
    type("recipes");
    noList("New folder");
    await wait(freeNameDelayMs);
    expect(ask).toHaveBeenCalledExactlyOnceWith({ name: "recipes", parent: undefined });
    expect(rowsOf("Folders")).toEqual(["recipes"]);
    expect(rowsOf("New folder")).toEqual(["Make a new folder recipes-2"]);
    expect(detail(row("Make a new folder recipes-2"))).toBe("~/projects/recipes-2");
    await act(async () => enter());
    expect(source.getState()!.projects).toMatchObject([{ path: "/home/u/projects/recipes" }]);
  });

  test("that somebody else makes first is refused, and the second press makes the free one", async () => {
    const { source } = await open();
    type("site");
    await wait(freeNameDelayMs);
    const make = vi.spyOn(source, "createProject");
    await act(async () => {
      await source.createProject({ name: "site" });
    });
    await click(row("Make a new folder site"));
    expect(form().getByRole("alert").textContent).toBe(
      "There is already something named site in ~/projects. Press again to make site-2.",
    );
    expect(field().value).toBe("site");
    await click(row("Make a new folder site-2"));
    expect(make.mock.calls.map(([{ name }]) => name)).toEqual(["site", "site", "site-2"]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("keeps a refusal to itself when another text was typed meanwhile", async () => {
    const { source } = await open();
    let refuse = () => {};
    vi.spyOn(source, "createProject").mockReturnValueOnce(
      new Promise((resolve) => (refuse = () => resolve(failed("The disk is full.")))),
    );
    type("site");
    await click(row("Make a new folder site"));
    type("other");
    await act(async () => refuse());
    expect(form().getByRole("alert").textContent).toBe("");
    expect(row("Make a new folder other").disabled).toBe(false);
  });

  test("without a first commit says so before the new session opens", async () => {
    const { source } = await open();
    const create = source.createProject;
    vi.spyOn(source, "createProject").mockImplementation(async (input) => {
      const made = await create.call(source, input);
      return made.ok ? ok({ ...made.value, noCommit: { reason: "no-git" } }) : made;
    });
    type("site");
    await click(row("Make a new folder site"));
    const step = within(screen.getByRole("dialog", { name: "No first commit yet" }));
    await click(step.getByRole("button", { name: "Go on" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(getMemory().project).toBe(source.getState()!.projects[0]!.id);
  });
});

describe("a repository", () => {
  const others = [repository("engine", { description: "Weaves algebraic patterns" })];

  test("typed as owner/name is looked up after a pause, and one press clones it", async () => {
    const { start, lookUp, source } = await open({ repositories: { others } });
    type("ada/eng");
    await wait(lookupDelayMs - 1);
    type("ada/engine");
    expect(detail(row(/ada\/engine/))).toBe("Looking it up…");
    await wait(lookupDelayMs - 1);
    expect(lookUp).not.toHaveBeenCalled();
    await wait(1);
    expect(lookUp).toHaveBeenCalledExactlyOnceWith({ owner: "ada", name: "engine" });
    expect(row("Clone ada/engine, Public")).toBeTruthy();
    expect(detail(row(/ada\/engine/))).toBe("Weaves algebraic patterns");
    expect(form().getByRole("heading", { name: "Clone into ~/projects" })).toBeTruthy();
    await click(row(/ada\/engine/));
    expect(start).toHaveBeenCalledExactlyOnceWith({ url: "https://github.com/ada/engine.git" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByLabelText("Incoming folder").textContent).toBe("engine");
    await wait(4000);
    const added = source.getState()!.projects[0]!;
    expect(added.path).toBe("/home/u/projects/engine");
    expect(getMemory().project).toBe(added.id);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("Enter while downloading sends once in the listed checkout", async () => {
    const { source } = await open({ repositories: { others } });
    const start = vi.spyOn(source, "startSession");
    type("ada/engine");
    await act(async () => enter());
    await wait(800);
    const box = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
    fireEvent.change(box, { target: { value: "Explain this checkout" } });
    await act(async () => {
      fireEvent.keyDown(box, { key: "Enter" });
      fireEvent.keyDown(box, { key: "Enter" });
    });
    expect(screen.getByText(/Will send when/)).toBeTruthy();
    expect(start).not.toHaveBeenCalled();
    await wait(4000);
    expect(start).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        project: source.getState()!.projects[0]!.id,
        text: "Explain this checkout",
        key: expect.any(String),
      }),
    );
    expect(start.mock.calls[0]![0].worktree).toBeUndefined();
  });

  test("that holds something to trust asks once it is cloned", async () => {
    const { source } = await open({ repositories: { others } });
    vi.spyOn(source, "holdsSomethingToTrust").mockResolvedValue({ ok: true, value: true });
    const starts = vi.spyOn(source, "startSession");
    type("ada/engine");
    await act(async () => enter());
    await wait(800);
    const box = screen.getByRole("textbox", { name: "Message" });
    fireEvent.change(box, { target: { value: "Read the files" } });
    await act(async () => {
      fireEvent.keyDown(box, { key: "Enter" });
    });
    await wait(4000);
    const trust = screen.getByRole("dialog", { name: "Trust this folder?" });
    expect(starts).not.toHaveBeenCalled();
    await click(within(trust).getByRole("button", { name: "Don't trust" }));
    await wait(50);
    expect(starts).toHaveBeenCalledTimes(1);
  });

  test("that GitHub does not show still offers a clone attempt before the reason", async () => {
    const { start } = await open();
    type("ada/gone");
    await wait(lookupDelayMs);
    const clone = row("Clone ada/gone");
    expect(detail(clone)).toBe(
      "You can still try to clone it. GitHub did not show this repository to this server.",
    );
    await click(clone);
    expect(start).toHaveBeenCalledExactlyOnceWith({ url: "https://github.com/ada/gone.git" });
  });

  test("keeps a different lookup failure after the invitation even when the list needs sign-in", async () => {
    const { start, lookUp } = await open({ repositories: { account: "signed-out" } });
    const reason = `GitHub could not be reached. Request ${"a".repeat(100)}\u200b timed out.`;
    lookUp.mockResolvedValueOnce(failed(reason, "forge_failed"));
    type("ada/engine");
    await wait(lookupDelayMs);
    const clone = row("Clone ada/engine");
    expect(detail(clone)).toBe(`You can still clone it. ${reason}`);
    const message = form().getByText(/^You can still clone it\./);
    expect(message.classList).toContain("whitespace-normal");
    expect(message.classList).toContain("wrap-anywhere");
    expect(message.querySelector('[data-hidden-character="U+200B"]')).toBeTruthy();
    expect(form().getByText(/^GitHub is signed out on this server\./)).toBeTruthy();
    expect(form().getByText("gh auth login")).toBeTruthy();
    await click(clone);
    expect(start).toHaveBeenCalledExactlyOnceWith({ url: "https://github.com/ada/engine.git" });
  });

  test("of one's own is found by its name without a lookup, and says who sees it", async () => {
    const repositories = [repository("notes", { private: true }), repository("paper")];
    const { lookUp, start } = await open({ repositories: { repositories } });
    type("note");
    await act(async () => {});
    expect(rowsOf("Your repositories")).toEqual(["Clone ada/notes, Private"]);
    type("ada/notes");
    await wait(lookupDelayMs);
    expect(lookUp).not.toHaveBeenCalled();
    expect(row("Clone ada/notes, Private")).toBeTruthy();
    await act(async () => enter());
    expect(start).toHaveBeenCalledExactlyOnceWith({ url: "https://github.com/ada/notes.git" });
  });

  test("that is a project already opens that one", async () => {
    const { start } = await open(
      { repositories: { others, projects: [{ project: "p1", owner: "Ada", name: "Engine" }] } },
      [project("p0", "other", "/other"), project("p1", "engine", "/engine")],
    );
    type("ada/engine");
    await wait(lookupDelayMs);
    await click(row("Open ada/engine, Already added · Public"));
    expect(start).not.toHaveBeenCalled();
    expect(getMemory().project).toBe("p1");
    expect(currentView(getHistory())).toEqual({ kind: "new" });
  });

  test.each([
    ["https://github.com/ada/engine/pull/7/files", "https://github.com/ada/engine.git"],
    ["ssh://git@forge.example/ada/engine", "ssh://git@forge.example/ada/engine"],
    ["git clone --depth 1 https://github.com/ada/engine.git", "https://github.com/ada/engine.git"],
    ["gh repo clone ada/engine -- --depth 1", "https://github.com/ada/engine.git"],
  ])("may be typed as %s", async (text, url) => {
    const { start } = await open();
    start.mockResolvedValue(failed("Not now"));
    type(text);
    await act(async () => enter());
    expect(start).toHaveBeenLastCalledWith({ url });
    expect(form().getByRole("alert").textContent).toBe("Not now");
    expect(field().value).toBe(text);
  });

  test("in a clone command shows what its name alone shows, and the text stays", async () => {
    const { lookUp } = await open({ repositories: { others } });
    const shown = () => ({
      heading: form().getByRole("heading", { name: /^Clone into/ }).textContent,
      rows: rowsOf("Repository"),
      detail: detail(row(/ada\/engine/)),
    });
    const command = "git clone -b fix/looms https://github.com/ada/engine.git my-copy";
    type(command);
    await wait(lookupDelayMs);
    expect(lookUp).toHaveBeenCalledExactlyOnceWith({ owner: "ada", name: "engine" });
    expect(field().value).toBe(command);
    const withCommand = shown();
    expect(withCommand.detail).toBe("Weaves algebraic patterns");
    type("ada/engine");
    await wait(lookupDelayMs);
    expect(shown()).toEqual(withCommand);
  });

  test("in a clone command that is a folder here already opens that one", async () => {
    const { start } = await open(
      { repositories: { others, projects: [{ project: "p1", owner: "ada", name: "engine" }] } },
      [project("p0", "other", "/other"), project("p1", "engine", "/engine")],
    );
    type("gh repo clone ada/engine");
    await wait(lookupDelayMs);
    expect(row("Open ada/engine, Already added · Public")).toBeTruthy();
    await act(async () => enter());
    expect(start).not.toHaveBeenCalled();
    expect(getMemory().project).toBe("p1");
  });

  test.each([
    ["signed-out", "You can open the existing folder."],
    [
      "signed-in",
      "You can open the existing folder. GitHub did not show this repository to this server.",
    ],
  ] as const)(
    "offers to open an existing folder when lookup fails while %s",
    async (account, text) => {
      const { start } = await open(
        { repositories: { account, projects: [{ project: "p1", owner: "acme", name: "widget" }] } },
        [project("p0", "other"), project("p1", "widget")],
      );
      type("gh repo clone acme/widget my-widget");
      await wait(lookupDelayMs);
      const existing = row("Open acme/widget, Already added");
      expect(detail(existing)).toBe(text);
      expect(form().queryByRole("heading", { name: /^Clone into/ })).toBeNull();
      await click(existing);
      expect(start).not.toHaveBeenCalled();
      expect(getMemory().project).toBe("p1");
    },
  );

  test("of one's own is found by the name alone in a clone command", async () => {
    await open({ repositories: { repositories: [repository("notes"), repository("paper")] } });
    type("gh repo clone notes");
    await act(async () => {});
    expect(rowsOf("Your repositories")).toEqual(["Clone ada/notes, Public"]);
  });

  test.each(["https://github.com/settings", "git clone https://github.com/settings"])(
    "with an address that names none is refused with the reason: %s",
    async (text) => {
      const { start } = await open();
      type(text);
      await act(async () => enter());
      expect(getOverlays().addProject).not.toBeNull();
      expect(form().getByRole("alert").textContent).toContain("does not name a repository");
      expect(start).not.toHaveBeenCalled();
    },
  );
});

describe("GitHub", () => {
  test("a pasted command can clone while signed out, with one explanation beside Sign in", async () => {
    useFastClock();
    const source = onComputer(
      createMockSource(
        { projects: [], sessions: [] },
        { forgeSignIn: fakeSignIn(), repositories: { account: "signed-out" } },
      ),
    );
    const start = vi.spyOn(source, "startClone");
    const { user } = renderApp({ source });
    await act(async () => openAddProject());
    const command = "gh repo clone acme/widget my-widget";
    await user.paste(command);
    await wait(lookupDelayMs);
    expect(field().value).toBe(command);
    expect(detail(row("Clone acme/widget"))).toBe("You can still clone it.");
    const status = form().getByText(/signed out|not signed in|sign in to GitHub on/i);
    expect(status.textContent).toBe(
      "GitHub is signed out on whale. You can clone public repositories without signing in.",
    );
    expect(row("Sign in").disabled).toBe(false);
    expect(row("Check again").disabled).toBe(false);
    await user.keyboard("{Enter}");
    expect(start).toHaveBeenCalledExactlyOnceWith({ url: "https://github.com/acme/widget.git" });
  });

  test("a signed-out lookup keeps its reason when the list has no sign-in step", async () => {
    const { lookUp, start } = await open();
    lookUp.mockResolvedValueOnce(failed("Sign in on the laptop.", "forge_signed_out"));
    type("acme/widget");
    await wait(lookupDelayMs);
    expect(detail(row("Clone acme/widget"))).toBe("You can still clone it. Sign in on the laptop.");
    await act(async () => enter());
    expect(start).toHaveBeenCalledExactlyOnceWith({ url: "https://github.com/acme/widget.git" });
  });

  test("signed out offers the sign-in where a repository may be meant, and a public one needs none", async () => {
    const signIn = fakeSignIn();
    const { source } = await open({
      forgeSignIn: signIn,
      repositories: { account: "signed-out" },
    });
    expect(form().queryByRole("button", { name: "Sign in" })).toBeNull();
    type("ada/engine");
    await act(async () => {});
    expect(row(/^Clone ada\/engine/).disabled).toBe(false);
    const list = vi.spyOn(source, "listRepositories");
    await click(row("Check again"));
    expect(list).toHaveBeenCalledExactlyOnceWith({ refresh: true });
    restoreRealTimers();
    list.mockResolvedValue({
      ok: true,
      value: { repositories: [repository("engine")], next: null, complete: true },
    });
    await signInFrom(dialog, signIn);
    await waitFor(() => expect(row("Clone ada/engine, Public")).toBeTruthy());
  });

  test("a clone refused for want of a sign-in offers it, and goes on after it", async () => {
    const signIn = fakeSignIn();
    const { source, start } = await open({ forgeSignIn: signIn });
    type("ada/restricted");
    await act(async () => enter());
    await wait(1000);
    restoreRealTimers();
    const region = () => document.querySelector<HTMLElement>("[data-clone-strip]")!;
    expect(within(region()).getByRole("button", { name: "Try again" })).toBeTruthy();
    fireEvent.click(within(region()).getByRole("button", { name: "Sign in to GitHub" }));
    await click(screen.getByRole("button", { name: "Get a code" }));
    await signIn.tell({ state: "signed-in", login: "ada", git: "set-up" });
    await click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(start).toHaveBeenCalledTimes(2));
    expect(start).toHaveBeenLastCalledWith(
      expect.objectContaining({ url: "https://github.com/ada/restricted.git" }),
    );
    expect(start.mock.lastCall![0]).not.toHaveProperty("name");
    expect(source.getClones().dismissed.size).toBe(1);
  });
});

test("the arrow keys go from the field through the rows and back", async () => {
  await open();
  fireEvent.keyDown(field(), { key: "ArrowDown" });
  expect(document.activeElement).toBe(row("atlas"));
  fireEvent.keyDown(row("atlas"), { key: "ArrowDown" });
  expect(document.activeElement).toBe(row("recipes"));
  fireEvent.keyDown(row("recipes"), { key: "ArrowUp" });
  fireEvent.keyDown(row("atlas"), { key: "ArrowUp" });
  expect(document.activeElement).toBe(field());
});

test("the focus starts in the field, and closing leads back to the button that opened it", async () => {
  const { user } = renderApp({ source: createMockSource({ projects: [], sessions: [] }) });
  const sidebar = within(screen.getByRole("complementary", { name: "Sidebar" }));
  await user.click(sidebar.getByRole("button", { name: "Add folder" }));
  await waitFor(() => expect(document.activeElement).toBe(field()));
  await user.keyboard("{Escape}");
  await waitFor(() =>
    expect(document.activeElement).toBe(sidebar.getByRole("button", { name: "Add folder" })),
  );
  act(() => openSettings("projects"));
  const projects = await screen.findByRole("group", { name: "Folders" });
  await user.click(within(projects).getByRole("button", { name: "Add folder…" }));
  await screen.findByRole("dialog", { name: "Add folder" });
  await user.keyboard("{Escape}");
  await screen.findByRole("group", { name: "Folders" });
  await waitFor(() =>
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Add folder…" })),
  );
});

test("the commands for github and for clone lead to it", async () => {
  const { user } = renderApp({
    source: createMockSource({ projects: [project("p1", "alpha", "/alpha")], sessions: [] }),
  });
  for (const words of ["github", "clone"]) {
    await user.keyboard("{Control>}k{/Control}");
    await user.keyboard(words);
    await user.click(await screen.findByRole("option", { name: /Add repository from GitHub/ }));
    expect(field()).toBeTruthy();
    act(closeAddProject);
  }
});

test("the project choice of New session leads to it", async () => {
  const { user } = renderApp({
    source: createMockSource({ projects: [project("p1", "alpha", "/alpha")], sessions: [] }),
  });
  await user.click(screen.getByRole("combobox", { name: "Folder" }));
  await user.click(await screen.findByRole("option", { name: "Add a folder…" }));
  expect(field()).toBeTruthy();
  expect(getMemory().project).not.toBe("add");
});

describe("a server", () => {
  async function connected(features: string[]) {
    const fake = fakeServer(connectedState(1, "0", features, "local"), true);
    holdTime();
    renderApp({ source: sourceOf(fake), desktop: {} });
    await act(async () => {});
    await act(async () => {
      fake.subscribed(1, { epoch: "e", seq: 1, reset: true, entities: [] });
      fake.replyTo("clones.subscribe", result({ clones: [] }));
      openAddProject();
    });
    const asked = (method: string) =>
      fake.requests.filter((one) => one.method === method).map(({ params }) => params);
    return { fake, asked };
  }
  const reveal = (fake: ReturnType<typeof fakeServer>, id: string) =>
    fake.changed(1, "e", 1, 2, [
      { kind: "project", id, seq: 2, data: { name: "app", path: "/p/app", trust: "ask" } },
    ]);

  test("that knows the places is asked for them, for the repository and for what to trust", async () => {
    const { fake, asked } = await connected([
      "project-places",
      "github-repositories",
      "new-folder",
      "git-folders",
    ]);
    const places = {
      home: "/home/u",
      before: [{ path: "/home/u/work/app", used: null }],
      usual: "/srv/code",
      inUsual: [{ path: "/srv/code/site", used: null }],
      complete: false,
    };
    await act(async () => fake.replyTo("projects.places", result(places)));
    expect(asked("projects.places")).toEqual([]);
    expect(rowsOf("Agents worked here before")).toEqual(["app"]);
    expect(rowsOf("/srv/code")).toEqual(["site"]);
    await wait(1500);
    expect(asked("projects.places")).toEqual([{}]);

    type("ada/engine");
    await wait(lookupDelayMs);
    expect(asked("forge.repository")).toEqual([{ forge: "github", owner: "ada", name: "engine" }]);
    type("");
    await click(row("app"));
    expect(asked("projects.add")).toEqual([{ path: "/home/u/work/app" }]);
    await act(async () =>
      fake.replyTo(
        "projects.add",
        result({ project: { id: "p1", name: "app", path: "/p/app", trust: "ask" } }),
      ),
    );
    await act(async () => reveal(fake, "p1"));
    expect(asked("projects.toTrust")).toEqual([{ project: "p1" }]);
    await act(async () => fake.replyTo("projects.toTrust", result({ holds: false })));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("that makes folders without a commit is not asked for a free name", async () => {
    const { asked } = await connected(["project-places", "new-folder"]);
    type("site");
    await wait(freeNameDelayMs);
    expect(row("Make a new folder site")).toBeTruthy();
    expect(asked("projects.freeName")).toEqual([]);
  });

  test("from before that shows its Git folders, looks nothing up and leaves the question to the session", async () => {
    const { fake, asked } = await connected(["github-repositories"]);
    expect(form().queryByRole("button", { name: "New folder" })).toBeNull();
    type("ada/engine");
    await wait(lookupDelayMs);
    expect(row("Clone ada/engine")).toBeTruthy();
    expect(asked("forge.repository")).toEqual([]);
    await act(async () => enter());
    expect(asked("projects.clone")).toEqual([{ url: "https://github.com/ada/engine.git" }]);
    expect(asked("projects.places")).toEqual([]);
    expect(fake.waiting()).not.toContain("projects.toTrust");
  });
});
