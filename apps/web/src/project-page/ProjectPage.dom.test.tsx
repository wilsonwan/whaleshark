import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, test, vi } from "vite-plus/test";
import {
  type Entity,
  letterIcon,
  folderArchiveFeature,
  folderPinsFeature,
  gitTextRulesFeature,
  projectChoicesFeature,
  sessionTitleInstructionsFeature,
  sharedProjectsFeature,
} from "@whaleshark/protocol";
import { failed, type Project, ready, type Session } from "../sessions";
import { currentView, getHistory, showView } from "../history";
import {
  createMockSource,
  createWorkspace,
  type MockOptions,
  newSessionView,
  renderApp,
} from "../test/app";
import { closePicker, openModes, openPicker, pickerName, shownMode } from "../test/composer-picker";
import { fakeMachines, forgeId, localSummary, sshSummary } from "../test/machines";
import {
  connectedState,
  type FakeServer,
  fakeServer,
  machine,
  onLocal,
  result,
} from "../test/server";
import { readSavedSetting } from "../saved-settings";
import { chooseScope } from "../settings";
import { openSettings } from "../shell";
import { deferred } from "../test/agents";
import { hour, project, session } from "../test/sessions";

const opus = { agent: "sample-ready", model: "sample-small", thinkingLevel: null, fast: false };
const picture = (path: string) => ({ path, url: `data:image/png;base64,${path}` });

async function start({
  own = {},
  sessions = [],
  iconChoices,
}: {
  own?: Partial<Project>;
  sessions?: Session[];
  iconChoices?: MockOptions["iconChoices"];
} = {}) {
  const source = createMockSource(
    { projects: [{ ...project("p1", "shop-web"), ...own }, project("p2", "api")], sessions },
    { agent: { reply: () => [], followUp: () => [] }, ...(iconChoices && { iconChoices }) },
  );
  const { user } = renderApp({ source });
  act(() => showView({ kind: "project", id: "p1" }));
  const page = within(document.querySelector<HTMLElement>('[data-view="project"]')!);
  const saved = () => source.getState()!.projects.find(({ id }) => id === "p1")!;
  const menu = async (item: string) => {
    await user.click(screen.getByRole("button", { name: "Actions for shop-web" }));
    await user.click(await screen.findByRole("menuitem", { name: item }));
  };
  const pick = async (label: string, option: string | RegExp) => {
    await user.click(page.getByRole("combobox", { name: label }));
    await user.click(await screen.findByRole("option", { name: option }));
  };
  return { source, user, page, saved, menu, pick };
}

describe("a page for a project", () => {
  test("a plain folder on an older server has no Git action", async () => {
    const source = createMockSource({
      projects: [project("p1")],
      sessions: [],
      bases: { p1: null },
    });
    vi.spyOn(source, "getConnection").mockReturnValue({
      source: "server",
      state: connectedState(1),
      live: true,
      tooOld: false,
      machine: "Computer",
    });
    const list = vi.spyOn(source, "listBases");
    renderApp({ source });
    act(() => showView({ kind: "project", id: "p1" }));
    await waitFor(() => expect(list).toHaveBeenCalledWith("p1"));
    expect(screen.queryByRole("button", { name: "Archive folder" })).toBeNull();
    expect(screen.getByRole("button", { name: "New session here" })).toBeTruthy();
    expect(screen.queryByText("Start Git here")).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Title instructions" })).toBeNull();
  });
  test("start Git in the project and replace the action with the first commit hint", async () => {
    const source = createMockSource({
      projects: [project("p1")],
      sessions: [],
      bases: { p1: null },
    });
    const startGit = vi.spyOn(source, "startGit").mockResolvedValueOnce(failed("Cannot start Git"));
    const { user } = renderApp({ source });
    act(() => showView({ kind: "project", id: "p1" }));
    await user.click(await screen.findByText("Start Git here"));
    await screen.findByText("Cannot start Git");
    await user.click(screen.getByText("Start Git here"));
    expect(startGit).toHaveBeenCalledWith({ project: "p1" });
    await screen.findByText("You can use a worktree after the first commit.");
    expect(screen.queryByText("Start Git here")).toBeNull();
  });
  test("New session here opens a new session in the project", async () => {
    const { user, page } = await start();
    await user.click(page.getByRole("button", { name: "New session here" }));
    expect(newSessionView()).toBeTruthy();
    expect(newSessionView()!.textContent).toContain("shop-web");
  });

  test("its sessions stand there without archived ones, subagents and those of other projects", async () => {
    const { user, page } = await start({
      sessions: [
        session("s1", { project: "p1", title: "Older", lastActivity: 1 }),
        session("s2", { project: "p1", title: "Newer", lastActivity: hour }),
        session("s3", { project: "p1", title: "Archived", archivedAt: 5 }),
        session("s4", { project: "p1", title: "Child", parent: "s1" }),
        session("s5", { project: "p2", title: "Elsewhere" }),
      ],
    });
    const list = within(page.getByRole("list", { name: "Sessions in shop-web" }));
    const rows = list.getAllByRole("button");
    expect(rows.map((row) => row.querySelector(".session-title")!.textContent)).toEqual([
      "Newer",
      "Older",
    ]);
    rows[0]!.focus();
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(rows[1]);
    await user.keyboard("{Enter}");
    expect(currentView(getHistory())).toEqual({ kind: "session", id: "s1" });
  });

  test("a long list shows ten, and the rest when asked", async () => {
    const { user, page } = await start({
      sessions: Array.from({ length: 14 }, (_, at) => session(`s${at}`, { project: "p1" })),
    });
    const list = page.getByRole("list", { name: "Sessions in shop-web" });
    expect(list.children).toHaveLength(10);
    await user.click(page.getByRole("button", { name: "Show all 14" }));
    expect(list.children).toHaveLength(14);
  });

  test("without sessions there is no list of them", async () => {
    const { page } = await start();
    expect(page.queryByRole("region", { name: "Sessions" })).toBeNull();
  });

  test("permissions are chosen here and count for a new session, until the default counts again", async () => {
    const { user, page, saved, pick } = await start();
    await pick("Permissions", "Ask for everything");
    await waitFor(() => expect(saved().startMode).toBe("ask"));
    await user.click(page.getByRole("button", { name: "New session here" }));
    await openModes(user);
    expect(shownMode()).toBe("Ask for everything");
    await closePicker(user);
    act(() => showView({ kind: "project", id: "p1" }));
    await user.click(screen.getByRole("combobox", { name: "Permissions" }));
    await user.click(await screen.findByRole("option", { name: "Full access (default)" }));
    await waitFor(() => expect(saved().startMode).toBeUndefined());
  });

  test("the agent and model are chosen here, and Use default takes that back", async () => {
    const { user, page, saved } = await start();
    const dialog = await openPicker(user);
    await user.click(await dialog.findByRole("button", { name: /^Sample small/ }));
    await waitFor(() => expect(saved().startAgent).toEqual(opus));
    if (screen.queryByRole("dialog", { name: "Agent and model" })) await closePicker(user);
    await user.click(page.getByRole("button", { name: "Use default" }));
    await waitFor(() => expect(saved().startAgent).toBeUndefined());
  });

  test("a new session starts with the project's agent and model", async () => {
    const { user, page } = await start({ own: { startAgent: opus } });
    await user.click(page.getByRole("button", { name: "New session here" }));
    await waitFor(() => expect(pickerName()).toContain("Sample small"));
  });

  test("a model that the computer does not have gives way to its own, and stays chosen", async () => {
    const startAgent = { ...opus, model: "gone-model" };
    const { user, page, saved } = await start({ own: { startAgent } });
    expect(
      await page.findByText("gone-model is not on this computer, which starts with Sample agent."),
    ).toBeTruthy();
    await user.click(page.getByRole("button", { name: "New session here" }));
    await waitFor(() => expect(pickerName()).toContain("Sample large"));
    expect(saved().startAgent).toEqual(startAgent);
  });

  test("where sessions work and what the project may bring along are chosen here", async () => {
    const { source, saved, page, pick } = await start();
    await page.findByRole("combobox", { name: "Work in" });
    const set = vi.spyOn(source, "setWorktreeSettings");
    await pick("Work in", "A new worktree");
    await waitFor(() => expect(set).toHaveBeenCalledWith("p1", { worktreeByDefault: true }));
    await pick("Its own settings and hooks", "Allowed");
    await waitFor(() => expect(saved().trust).toBe("trusted"));
  });

  test("a choice that fails says why and shows what counts", async () => {
    const { source, page, pick } = await start();
    source.setProjectChoices = () => Promise.resolve(failed("The disk is full."));
    await pick("Permissions", "Auto");
    expect((await page.findByRole("alert")).textContent).toBe("The disk is full.");
    expect(page.getByRole("combobox", { name: "Permissions" }).textContent).toContain(
      "Full access",
    );
  });
});

describe("session titles in a folder", () => {
  const field = () =>
    screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Title instructions" });

  test("Folder settings opens the current folder’s editor and saves back to its page", async () => {
    const { user, menu, saved } = await start({ own: { titleInstructions: "Use German." } });
    await menu("Folder settings");
    const folders = within(await screen.findByRole("group", { name: "Folders" }));
    const editor = folders.getByRole<HTMLTextAreaElement>("textbox", {
      name: "Title instructions",
    });
    expect(editor.value).toBe("Use German.");
    await user.clear(editor);
    await user.tab();
    await waitFor(() => expect(saved().titleInstructions).toBeUndefined());
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("group", { name: "Folders" })).toBeNull();
    expect(field().value).toBe("");
  });

  test("even outside Git, blank follows the computer and blur saves only the folder override", async () => {
    const source = createMockSource({
      projects: [project("p1")],
      sessions: [],
      bases: { p1: null },
    });
    await source.updateSettings({ titleInstructions: "Use uppercase." });
    const save = vi.spyOn(source, "setProjectChoices");
    const { user } = renderApp({ source });
    act(() => showView({ kind: "project", id: "p1" }));
    expect(field().rows).toBe(4);
    expect(field().value).toBe("");
    expect(field().placeholder).toContain("German");
    expect(screen.getByText(/Leave blank to follow the computer/)).toBeTruthy();
    await user.type(field(), "Use German.{Enter}Keep punctuation.");
    expect(save).not.toHaveBeenCalled();
    await user.tab();
    const titleInstructions = "Use German.\nKeep punctuation.";
    expect(save).toHaveBeenCalledExactlyOnceWith("p1", { titleInstructions });
    await waitFor(() =>
      expect(source.getState()!.projects[0]!.titleInstructions).toBe(titleInstructions),
    );
    await user.clear(field());
    await user.paste(" \n\t");
    await user.tab();
    expect(save).toHaveBeenLastCalledWith("p1", { titleInstructions: "" });
    await waitFor(() => expect(field().value).toBe(""));
    expect(source.getState()!.settings?.titleInstructions).toBe("Use uppercase.");
    await act(
      async () => void source.setProjectChoices("p1", { titleInstructions: "From another app." }),
    );
    expect(field().value).toBe("From another app.");
  });

  test("a complete rejected draft and its error stay out of the next folder", async () => {
    const { source, user, page, saved } = await start({ own: { titleInstructions: "Original" } });
    const save = vi.spyOn(source, "setProjectChoices");
    const long = "é".repeat(1001);
    await user.clear(field());
    await user.paste(long);
    await user.tab();
    expect((await page.findByRole("alert")).textContent).toContain("2,000 UTF-8 bytes");
    expect(field().value).toBe(long);
    expect(save).not.toHaveBeenCalled();
    save.mockResolvedValueOnce(failed("Cannot save the folder."));
    await user.clear(field());
    await user.paste("Use uppercase.");
    await user.tab();
    expect((await page.findByRole("alert")).textContent).toContain("Cannot save the folder.");
    expect(field().value).toBe("Use uppercase.");
    expect(saved().titleInstructions).toBe("Original");
    act(() => showView({ kind: "project", id: "p2" }));
    expect(field().value).toBe("");
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("how commits and pull requests are written in the folder", () => {
  const style = () => screen.getByRole("combobox", { name: "Style" });
  const rules = () => screen.queryByRole<HTMLTextAreaElement>("textbox", { name: "Your rules" });

  test("the computer's choice counts until the folder has its own, whose rules stay with every choice", async () => {
    const { source, user, page, saved, pick } = await start();
    await act(async () => void source.updateSettings({ gitTextStyle: "conventional" }));
    await page.findByRole("combobox", { name: "Style" });
    expect(style().textContent).toBe("As set for this computer (Conventional Commits)");
    expect(rules()).toBeNull();
    await pick("Style", "Your rules");
    await waitFor(() => expect(document.activeElement).toBe(rules()));
    expect(page.getByText(/until you write a rule below/)).toBeTruthy();
    await user.paste("Start every title with TEA:");
    await user.tab();
    const kept = { rules: "Start every title with TEA:" };
    await waitFor(() => expect(saved().gitText).toEqual({ style: "custom", ...kept }));
    expect(page.getByText("Written the way your rules say")).toBeTruthy();
    await pick("Style", "Like this repository");
    await waitFor(() => expect(saved().gitText).toEqual({ style: "repository", ...kept }));
    expect(rules()).toBeNull();
    await pick("Style", "Your rules");
    await waitFor(() => expect(rules()?.value).toBe(kept.rules));
    expect(document.activeElement).not.toBe(rules());
    await pick("Style", /^As set for this computer/);
    await waitFor(() => expect(saved().gitText).toEqual({ style: "inherit", ...kept }));
  });

  test("a text that is refused stays in the field, and a later one from elsewhere shows", async () => {
    const { source, user, page, saved } = await start({
      own: { gitText: { style: "custom", rules: "Short" } },
    });
    await page.findByRole("combobox", { name: "Style" });
    await user.click(rules()!);
    await user.paste("x".repeat(2000));
    await user.tab();
    expect((await page.findByRole("alert")).textContent).toContain("at most 2,000");
    expect(rules()!.value).toHaveLength(2005);
    const refuse = vi
      .spyOn(source, "setProjectChoices")
      .mockResolvedValueOnce(failed("The disk is full."));
    await user.clear(rules()!);
    await user.type(rules()!, "Shorter");
    await user.tab();
    expect((await page.findByRole("alert")).textContent).toBe("The disk is full.");
    expect(rules()!.value).toBe("Shorter");
    refuse.mockRestore();
    await user.click(rules()!);
    await user.tab();
    await waitFor(() => expect(saved().gitText?.rules).toBe("Shorter"));
    await act(
      async () =>
        void source.setProjectChoices("p1", { gitText: { style: "custom", rules: "Elsewhere" } }),
    );
    expect(rules()!.value).toBe("Elsewhere");
  });

  test("a folder without Git has no such choice", async () => {
    const source = createMockSource({
      projects: [project("p1")],
      sessions: [],
      bases: { p1: null },
    });
    renderApp({ source });
    act(() => showView({ kind: "project", id: "p1" }));
    await screen.findByText("Start Git here");
    expect(screen.queryByRole("combobox", { name: "Style" })).toBeNull();
  });
});

describe("the menu of the page", () => {
  test("renames the project in its place", async () => {
    const { user, menu, saved } = await start();
    await menu("Rename");
    const field = screen.getByRole("textbox", { name: "Folder name" });
    await user.clear(field);
    await user.type(field, "Shop{Enter}");
    await waitFor(() => expect(saved().name).toBe("Shop"));
    expect(screen.getByRole("heading", { name: "Shop", level: 1 })).toBeTruthy();
  });

  test("offers the pictures of the project and its letter as its icon", async () => {
    const { user, menu, saved } = await start({
      iconChoices: { p1: [picture("logo.png"), picture("web/icon.png")] },
    });
    await menu("Change icon…");
    const dialog = within(await screen.findByRole("dialog", { name: "Change icon" }));
    const found = await dialog.findByRole("button", { name: "logo.png" });
    expect(found.getAttribute("aria-pressed")).toBe("true");
    await user.click(dialog.getByRole("button", { name: "web/icon.png" }));
    await waitFor(() => expect(saved().icon).toBe("web/icon.png"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    await menu("Change icon…");
    await user.click(await screen.findByRole("button", { name: "The first letter" }));
    await waitFor(() => expect(saved().icon).toBe(letterIcon));

    await menu("Change icon…");
    await user.click(await screen.findByRole("button", { name: "logo.png" }));
    await waitFor(() => expect(saved().icon).toBeUndefined());
  });

  test("says what to do when the project has no picture", async () => {
    const { menu } = await start();
    await menu("Change icon…");
    expect(await screen.findByText(/There is no picture in the folder/)).toBeTruthy();
  });

  test("archive keeps the page, settings, sessions and pin, and Settings brings it back in place", async () => {
    const { user, page, menu, saved } = await start({
      sessions: [session("s1", { project: "p1", title: "Draft a plan" })],
    });
    const original = saved();
    await menu("Pin");
    const pins = readSavedSetting("sidebar.pinnedFolders");
    expect(pins).toEqual(["project:p1"]);
    await user.click(page.getByRole("button", { name: "Archive folder" }));
    expect(currentView(getHistory())).toEqual({ kind: "project", id: "p1" });
    expect(saved()).toEqual({ ...original, archived: true });
    const title = screen.getByRole("heading", { name: "shop-web", level: 1 });
    expect(within(title.parentElement!).getByText("Archived")).toBeTruthy();
    expect(page.queryByRole("button", { name: "New session here" })).toBeNull();
    expect(page.getByRole("combobox", { name: "Permissions" })).toBeTruthy();
    expect(page.getByText("Draft a plan")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    await user.click(page.getByRole("button", { name: "Bring back" }));
    expect(saved()).toEqual(original);
    await user.click(page.getByRole("button", { name: "Archive folder" }));
    act(() => openSettings("projects"));
    const settings = within(await screen.findByRole("group", { name: "Folders" }));
    const active = within(settings.getByRole("region", { name: "Folders" }));
    expect(active.queryByText("shop-web")).toBeNull();
    const archived = within(settings.getByRole("region", { name: "Archived" }));
    expect(archived.getByText("shop-web")).toBeTruthy();
    expect(archived.getByText("/code/p1")).toBeTruthy();
    await user.click(archived.getByRole("button", { name: "Bring back" }));
    expect(settings.queryByRole("region", { name: "Archived" })).toBeNull();
    expect(active.getAllByRole("button", { name: /^Actions for/ })[0]?.ariaLabel).toBe(
      "Actions for shop-web",
    );
    expect(readSavedSetting("sidebar.pinnedFolders")).toEqual(pins);
    expect(saved()).toEqual(original);
  });

  test("opening an archived page from Settings keeps keyboard focus on the folder", async () => {
    const { user } = await start({ own: { archived: true } });
    act(() => showView({ kind: "new" }));
    act(() => openSettings("projects"));
    const settings = within(await screen.findByRole("group", { name: "Folders" }));
    const actions = "Actions for shop-web";
    await user.click(settings.getByRole("button", { name: actions }));
    await user.click(await screen.findByRole("menuitem", { name: "Open folder" }));
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("button", { name: actions })),
    );
    expect(screen.getByRole("button", { name: "Bring back" })).toBeTruthy();
  });

  test("a pending archive disables another press and a refusal keeps the folder active", async () => {
    const { source, user, page, saved } = await start();
    const gate = deferred<void>();
    const change = vi
      .spyOn(source, "setProjectArchived")
      .mockReturnValueOnce(gate.promise.then(() => failed("No room on disk.")));
    const button = page.getByRole<HTMLButtonElement>("button", { name: "Archive folder" });
    await user.click(button);
    expect(button.disabled).toBe(true);
    expect(saved().archived).toBeUndefined();
    await act(async () => gate.resolve());
    expect(page.getByRole("alert").textContent).toBe("No room on disk.");
    expect(page.getByRole("button", { name: "New session here" })).toBeTruthy();
    await user.click(button);
    expect(change).toHaveBeenCalledTimes(2);
    expect(saved().archived).toBe(true);
    expect(page.queryByRole("alert")).toBeNull();
  });
});

test("the name of the project above a session leads to the page", async () => {
  const { user } = await start({ sessions: [session("s1", { project: "p1" })] });
  act(() => showView({ kind: "session", id: "s1" }));
  const main = within(screen.getByRole("main"));
  await user.click(main.getByRole("button", { name: "shop-web" }));
  expect(currentView(getHistory())).toEqual({ kind: "project", id: "p1" });
});

describe("on several computers", () => {
  const atlas = { sharedKey: "github.com/acme/atlas", address: "https://github.com/acme/atlas" };
  const entity = (id: string, data: object = {}): Entity => ({
    kind: "project",
    id,
    seq: 1,
    data: { name: "atlas", path: "/work/atlas", trust: "ask", ...atlas, ...data },
  });
  const asked = (fake: FakeServer, method: string) =>
    fake.requests.filter((request) => request.method === method).map(({ params }) => params);

  const inGit = {
    current: { branch: "main", commit: "a".repeat(7) },
    local: [{ branch: "main" }],
    remote: [],
    default: { kind: "current" },
    truncated: false,
    omitted: 0,
    defaults: { worktreeByDefault: false, defaultBase: null, copyIgnored: [] },
  };

  async function answerBases(fake: FakeServer) {
    await waitFor(() => expect(fake.waiting()).toContain("worktrees.bases"));
    await act(async () => {
      while (fake.waiting().includes("worktrees.bases"))
        fake.replyTo("worktrees.bases", result(inGit));
    });
  }

  async function open(
    laptopFeatures = [sharedProjectsFeature, projectChoicesFeature],
    features = [sharedProjectsFeature, projectChoicesFeature],
    own: Partial<Project> = {},
  ) {
    const states = [
      connectedState(1, "1", features),
      connectedState(1, "1", laptopFeatures, forgeId),
    ];
    const machines = fakeMachines([
      localSummary(states[0], { name: "office" }),
      sshSummary(forgeId, "laptop", undefined, { state: states[1] }),
    ]);
    const [office, laptop] = [fakeServer(states[0]), fakeServer(states[1])];
    machines.part.server = (id) => (id === "local" ? office.server : laptop.server);
    const desktop = { machines: machines.part, server: office.server };
    const workspace = createWorkspace(desktop);
    const { user } = renderApp({ workspace, desktop });
    await waitFor(() => {
      for (const fake of [office, laptop]) expect(fake.waiting()).toContain("directory.subscribe");
    });
    const reset = { epoch: "e", seq: 1, reset: true };
    await act(async () => {
      office.subscribed(1, { ...reset, entities: [machine("office", 1), entity("a", own)] });
      laptop.subscribed(1, { ...reset, entities: [machine("laptop", 1), entity("b", own)] });
    });
    await waitFor(() =>
      expect(
        workspace.source.getState()?.machines.filter((row) => ready(row.connection)),
      ).toHaveLength(2),
    );
    act(() => showView({ kind: "project", id: `shared:${atlas.sharedKey}` }));
    const page = within(document.querySelector<HTMLElement>('[data-view="project"]')!);
    const stopOffice = () =>
      act(async () => {
        const stopped = localSummary({ ...onLocal, state: "connecting" }, { name: "office" });
        machines.set([stopped, ...(await machines.part.list()).slice(1)]);
        office.setState(stopped.state);
      });
    return { user, office, laptop, page, stopOffice };
  }

  const supportsArchive = [sharedProjectsFeature, projectChoicesFeature, folderArchiveFeature];

  test("a joined folder needs every server updated and connected before a write", async () => {
    const { page, office, laptop, stopOffice } = await open(supportsArchive);
    expect(page.getByText("Update the server on office first.")).toBeTruthy();
    const button = page.getByRole<HTMLButtonElement>("button", { name: "Archive folder" });
    expect(button.disabled).toBe(true);
    await stopOffice();
    expect(await page.findByText("Connect to office first.")).toBeTruthy();
    expect(button.disabled).toBe(true);
    expect(asked(laptop, "projects.setArchived")).toEqual([]);
    expect(asked(office, "projects.setArchived")).toEqual([]);
  });

  test("a partial archive reports each computer and retries with its local folder id", async () => {
    const { page, office, laptop, user } = await open(supportsArchive, supportsArchive);
    const archive = () => user.click(page.getByRole("button", { name: "Archive folder" }));
    const method = "projects.setArchived";
    await archive();
    expect(asked(office, method)).toEqual([{ id: "a", archived: true }]);
    expect(asked(laptop, method)).toEqual([{ id: "b", archived: true }]);
    const confirm = (fake: FakeServer, id: string) => {
      const folder = entity(id, { archived: true });
      fake.changed(1, "e", 1, 2, [{ ...folder, seq: 2 }]);
      fake.replyTo(method, result({ project: { id, ...folder.data } }));
    };
    await act(async () => {
      confirm(office, "a");
      laptop.replyTo(method, { outcome: "error", code: "not_allowed", message: "Disk full." });
    });
    expect((await page.findByRole("alert")).textContent).toContain(
      "Archived on office. laptop — Disk full.",
    );
    expect(page.getByRole("button", { name: "New session here" })).toBeTruthy();
    await archive();
    await act(async () => {
      office.replyTo(
        method,
        result({ project: { id: "a", ...entity("a", { archived: true }).data } }),
      );
      confirm(laptop, "b");
    });
    const title = screen.getByRole("heading", { name: "atlas", level: 1 });
    await within(title.parentElement!).findByText("Archived");
    expect(page.queryByRole("alert")).toBeNull();
    expect(page.queryByRole("button", { name: "New session here" })).toBeNull();
  });

  test("a pin on the laptop applies to the joined folder even with an older office server", async () => {
    const { user } = await open([sharedProjectsFeature, folderPinsFeature]);
    await user.click(screen.getByRole("button", { name: "Actions for atlas" }));
    await user.click(await screen.findByRole("menuitem", { name: "Pin" }));
    expect(readSavedSetting("sidebar.pinnedFolders")).toEqual([
      "project:a\nshared:" + atlas.sharedKey,
    ]);
  });

  test("each computer has its own permissions and trust, and a change of one stays there", async () => {
    const { user, office, laptop, page } = await open();
    const list = within(page.getByRole("group", { name: "Computers with atlas" }));
    expect(list.getAllByRole("combobox", { name: "Permissions" })).toHaveLength(2);
    expect(list.getAllByRole("combobox", { name: "Its own settings and hooks" })).toHaveLength(2);
    await user.click(list.getAllByRole("combobox", { name: "Permissions" })[1]!);
    await user.click(await screen.findByRole("option", { name: "Ask for everything" }));
    await waitFor(() =>
      expect(asked(laptop, "projects.setChoices")).toEqual([{ project: "b", startMode: "ask" }]),
    );
    expect(asked(office, "projects.setChoices")).toEqual([]);
  });

  test("the letter as its icon is chosen once for all", async () => {
    const { user, office, laptop } = await open();
    await user.click(screen.getByRole("button", { name: "Actions for atlas" }));
    await user.click(await screen.findByRole("menuitem", { name: "Change icon…" }));
    await waitFor(() => expect(asked(office, "projects.icons")).toHaveLength(1));
    const icons = [{ path: "logo.png", version: "1", type: "image/png", data: "AAAA" }];
    await act(async () => office.replyTo("projects.icons", result({ icons })));
    await user.click(await screen.findByRole("button", { name: "The first letter" }));
    await waitFor(() => {
      expect(asked(office, "projects.setChoices")).toEqual([{ project: "a", icon: "" }]);
      expect(asked(laptop, "projects.setChoices")).toEqual([{ project: "b", icon: "" }]);
    });
  });

  test("an older server is not asked for what it does not know", async () => {
    const { office, laptop, page, user } = await open([sharedProjectsFeature]);
    const list = within(page.getByRole("group", { name: "Computers with atlas" }));
    expect(list.getAllByRole("combobox", { name: "Permissions" })).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "Actions for atlas" }));
    await user.click(await screen.findByRole("menuitem", { name: "Change icon…" }));
    const icons = [{ path: "logo.png", version: "1", type: "image/png", data: "AAAA" }];
    await act(async () => office.replyTo("projects.icons", result({ icons })));
    await user.click(await screen.findByRole("button", { name: "The first letter" }));
    await waitFor(() => expect(asked(office, "projects.setChoices")).toHaveLength(1));
    expect(asked(laptop, "projects.setChoices")).toEqual([]);
  });

  const offered = [sharedProjectsFeature, projectChoicesFeature, gitTextRulesFeature];

  async function openTitleSettings(officeSupports: boolean, scope: string | null = null) {
    const features = [...offered, sessionTitleInstructionsFeature];
    const { user, office, laptop, page } = await open(
      features,
      officeSupports ? features : offered,
    );
    expect(page.getByRole("textbox", { name: "Title instructions" })).toBeTruthy();
    if (scope !== null) act(() => chooseScope(scope));
    await user.click(screen.getByRole("button", { name: "Actions for atlas" }));
    await user.click(await screen.findByRole("menuitem", { name: "Folder settings" }));
    const folders = within(await screen.findByRole("group", { name: "Folders" }));
    return { user, office, laptop, folders };
  }

  test.each([true, false])(
    "Folder settings has one shared editor when office supports title instructions: %s",
    async (supported) => {
      const { user, office, laptop, folders } = await openTitleSettings(supported);
      await user.type(folders.getByRole("textbox", { name: "Title instructions" }), "Use German.");
      await user.tab();
      await waitFor(() => {
        expect(asked(office, "projects.setChoices")).toEqual(
          supported ? [{ project: "a", titleInstructions: "Use German." }] : [],
        );
        expect(asked(laptop, "projects.setChoices")).toEqual([
          { project: "b", titleInstructions: "Use German." },
        ]);
      });
    },
  );

  test("a joined folder keeps a refusal that arrives after its editor is collapsed", async () => {
    const { user, office, laptop, folders } = await openTitleSettings(true);
    const toggle = () => user.click(folders.getByRole("button", { name: /^atlas/ }));
    const field = () =>
      folders.getByRole<HTMLTextAreaElement>("textbox", { name: "Title instructions" });
    await user.type(field(), "Use German.");
    await toggle();
    expect(folders.queryByRole("textbox", { name: "Title instructions" })).toBeNull();
    await act(async () => {
      office.replyTo("projects.setChoices", result({}));
      laptop.replyTo("projects.setChoices", {
        outcome: "error",
        code: "not_allowed",
        message: "Disk full.",
      });
    });
    await toggle();
    expect(field().value).toBe("Use German.");
    expect(folders.getByRole("alert").textContent).toContain("laptop did not change: Disk full.");
    await user.click(field());
    await user.tab();
    expect(asked(laptop, "projects.setChoices")).toEqual([
      { project: "b", titleInstructions: "Use German." },
    ]);
    await act(async () => {
      office.replyTo("projects.setChoices", result({}));
      laptop.replyTo("projects.setChoices", result({}));
    });
    expect(folders.queryByRole("alert")).toBeNull();
  });

  test.each([
    { scope: "local", both: false },
    { scope: forgeId, both: false },
    { scope: forgeId, both: true },
  ])(
    "Folder settings reveals the supporting laptop for scope $scope (both supported: $both)",
    async ({ scope, both }) => {
      const { user, office, laptop, folders } = await openTitleSettings(both, scope);
      expect(screen.getByRole("combobox", { name: "Applies to" }).textContent).toContain("laptop");
      await user.type(folders.getByRole("textbox", { name: "Title instructions" }), "Use German.");
      await user.tab();
      expect(asked(office, "projects.setChoices")).toEqual([]);
      expect(asked(laptop, "projects.setChoices")).toEqual([
        { project: "b", titleInstructions: "Use German." },
      ]);
    },
  );

  test("only the computer offering title instructions gets a folder override", async () => {
    const { user, office, laptop, page } = await open(
      [...offered, sessionTitleInstructionsFeature],
      offered,
    );
    const field = page.getByRole<HTMLTextAreaElement>("textbox", { name: "Title instructions" });
    await user.type(field, "Use German.");
    await user.tab();
    expect(asked(office, "projects.setChoices")).toEqual([]);
    await waitFor(() =>
      expect(asked(laptop, "projects.setChoices")).toEqual([
        { project: "b", titleInstructions: "Use German." },
      ]),
    );
    await act(async () =>
      laptop.replyTo("projects.setChoices", { outcome: "failure", reason: "connection_lost" }),
    );
    expect((await page.findByRole("alert")).textContent).toContain("laptop did not change");
    expect(field.value).toBe("Use German.");
  });

  test("a title draft for a joined folder does not move to another set of computers", async () => {
    const features = [...offered, sessionTitleInstructionsFeature];
    const { user, office, laptop, page, stopOffice } = await open(features, features, {
      titleInstructions: "Saved",
    });
    const field = () =>
      page.getByRole<HTMLTextAreaElement>("textbox", { name: "Title instructions" });
    await user.type(field(), " draft");
    expect(field().value).toBe("Saved draft");
    await stopOffice();
    expect(field().value).toBe("Saved");
    await user.clear(field());
    await user.tab();
    expect(asked(office, "projects.setChoices")).toEqual([]);
    expect(asked(laptop, "projects.setChoices")).toEqual([{ project: "b", titleInstructions: "" }]);
  });

  test("a style goes to each computer that offers it, and one that refuses is named", async () => {
    const { user, office, laptop, page } = await open(offered, offered);
    await answerBases(office);
    await user.click(await page.findByRole("combobox", { name: "Style" }));
    await user.click(await screen.findByRole("option", { name: "Conventional Commits" }));
    const gitText = { style: "conventional", rules: "" };
    await waitFor(() => {
      expect(asked(office, "projects.setChoices")).toEqual([{ project: "a", gitText }]);
      expect(asked(laptop, "projects.setChoices")).toEqual([{ project: "b", gitText }]);
    });
    await act(async () => {
      office.replyTo("projects.setChoices", result({}));
      laptop.replyTo("projects.setChoices", { outcome: "failure", reason: "connection_lost" });
    });
    expect((await page.findByRole("alert")).textContent).toMatch(/^laptop did not change: /);
  });

  test("the style is there while only the second computer is connected", async () => {
    const { laptop, page, stopOffice } = await open(offered, offered);
    await stopOffice();
    await answerBases(laptop);
    expect(await page.findByRole("combobox", { name: "Work in" })).toBeTruthy();
    expect(await page.findByRole("combobox", { name: "Style" })).toBeTruthy();
  });

  test("rules being typed stay when their computer stops, and go to the one that is left", async () => {
    const { user, office, laptop, page, stopOffice } = await open(offered, offered, {
      gitText: { style: "custom", rules: "" },
    });
    await answerBases(office);
    const field = await page.findByRole<HTMLTextAreaElement>("textbox", { name: "Your rules" });
    await user.type(field, "Start with");
    await stopOffice();
    expect(document.activeElement).toBe(field);
    await answerBases(laptop);
    await user.type(field, " TEA:");
    await user.tab();
    const gitText = { style: "custom", rules: "Start with TEA:" };
    await waitFor(() =>
      expect(asked(laptop, "projects.setChoices")).toEqual([{ project: "b", gitText }]),
    );
    expect(asked(office, "projects.setChoices")).toEqual([]);
  });

  test("the style is not there when no computer of the folder offers it", async () => {
    const { office, page } = await open();
    await answerBases(office);
    await page.findByRole("combobox", { name: "Work in" });
    expect(page.queryByRole("combobox", { name: "Style" })).toBeNull();
  });
});
