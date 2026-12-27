import type { Entity } from "@whaleshark/protocol";
import {
  folderPinsFeature,
  gitHubRepositoriesFeature,
  newFolderFeature,
  sharedProjectsFeature,
  projectRelocationFeature,
} from "@whaleshark/protocol";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, test } from "vite-plus/test";
import { ready } from "../sessions";
import { closeSettings, openAddProject, openSettings } from "../shell";
import { readSavedSetting, writeSavedSetting } from "../saved-settings";
import { chooseScope } from "../settings";
import { createWorkspace, renderApp } from "../test/app";
import { changed, refused, running } from "../test/clones";
import { anvilId, fakeMachines, forgeId, localSummary, sshSummary } from "../test/machines";
import {
  connectedState,
  fakeServer,
  type FakeServer,
  machine,
  result,
  sessionEntity,
} from "../test/server";
import { resetAlsoOn } from "./also-on";

const features = [
  folderPinsFeature,
  sharedProjectsFeature,
  newFolderFeature,
  gitHubRepositoriesFeature,
];
const address = "https://github.com/acme/atlas.git";
const atlas = { address, sharedKey: "github.com/acme/atlas" };

const project = (id: string, name: string, data: object = {}): Entity => ({
  kind: "project",
  id,
  seq: 1,
  data: { name, path: `/work/${name}`, trust: "ask", ...data },
});

/** An app that knows the computers office, laptop and shelf, of which shelf is off. */
async function start({
  office = [] as Entity[],
  laptop = [] as Entity[],
  relocate = false,
  controlClones = false,
} = {}) {
  resetAlsoOn();
  const states = [
    connectedState(1, "1", features),
    connectedState(1, "1", relocate ? [...features, projectRelocationFeature] : features, forgeId),
  ];
  const off = { state: "connecting", socket: "ssh://shelf", machine: anvilId } as const;
  const machines = fakeMachines([
    localSummary(states[0], { name: "office" }),
    sshSummary(forgeId, "laptop", undefined, { state: states[1] }),
    sshSummary(anvilId, "shelf", off),
  ]);
  const a = fakeServer(states[0], controlClones);
  const b = fakeServer(states[1], controlClones);
  const c = fakeServer(off);
  machines.part.server = (id) => (id === "local" ? a.server : id === forgeId ? b.server : c.server);
  const desktop = { machines: machines.part, server: a.server };
  const workspace = createWorkspace(desktop);
  const { user } = renderApp({ workspace, desktop });
  await waitFor(() => {
    for (const fake of [a, b]) expect(fake.waiting()).toContain("directory.subscribe");
  });
  await act(async () => {
    const directory = { epoch: "e", seq: 1, reset: true };
    a.subscribed(1, { ...directory, entities: [machine("office", 1), ...office] });
    b.subscribed(1, { ...directory, entities: [machine("laptop", 1), ...laptop] });
  });
  await waitFor(() =>
    expect(
      workspace.source.getState()?.machines.filter((row) => ready(row.connection)),
    ).toHaveLength(2),
  );
  act(() => openSettings("projects"));
  const page = within(await screen.findByRole("group", { name: "Folders" }));
  const comes = (fake: FakeServer, entity: Entity) =>
    act(async () => fake.changed(1, "e", 1, 2, [{ ...entity, seq: 2 }]));
  const open = async (name: RegExp) => user.click(page.getByRole("button", { name }));
  const menu = async (name: string, item: string) => {
    await user.click(page.getByRole("button", { name: `Actions for ${name}` }));
    await user.click(await screen.findByRole("menuitem", { name: item }));
  };
  const comesBack = async () => {
    const state = connectedState(1, "1", features, anvilId);
    machines.set([
      localSummary(states[0], { name: "office" }),
      sshSummary(forgeId, "laptop", undefined, { state: states[1] }),
      sshSummary(anvilId, "shelf", undefined, { state }),
    ]);
    c.setState(state);
    await waitFor(() => expect(c.waiting()).toContain("directory.subscribe"));
    await act(async () =>
      c.subscribed(1, { epoch: "e", seq: 1, reset: true, entities: [machine("shelf", 1)] }),
    );
  };
  return { user, office: a, laptop: b, shelf: c, page, comes, open, menu, comesBack, workspace };
}

const asked = (fake: FakeServer, method: string) =>
  fake.requests.filter((request) => request.method === method).map(({ params }) => params);

test("a project on two computers is one entry that names them, and shows its address", async () => {
  const { page, open } = await start({
    office: [project("p1", "atlas", atlas), project("p2", "alone")],
    laptop: [project("p1", "atlas", atlas)],
  });
  expect(page.getAllByRole("button", { name: /^Actions for/ })).toHaveLength(2);
  const entry = page.getByRole("button", { name: /^atlas/ });
  expect(entry.textContent).toBe("atlasoffice, laptop");
  expect(page.queryByText(address)).toBeNull();
  await open(/^atlas/);
  expect(page.getByText(address)).toBeTruthy();
  expect(page.getByRole("button", { name: "Add atlas on shelf" })).toBeTruthy();
  await open(/^alone/);
  expect(page.queryByRole("button", { name: /^Add alone/ })).toBeNull();
});

test("the sidebar groups the sessions of both computers under one heading, and no row repeats it", async () => {
  const at = (id: string) => sessionEntity(id, 1, { title: `Work ${id}`, project: id });
  await start({
    office: [project("p1", "atlas", atlas), at("p1")],
    laptop: [project("p2", "atlas", atlas), at("p2")],
  });
  act(() => writeSavedSetting("sidebar.grouping", "project"));
  const sidebar = screen.getByRole("complementary", { name: "Sidebar", hidden: true });
  const headings = within(sidebar).getAllByRole("heading", { hidden: true });
  expect(headings.map((heading) => heading.textContent)).toEqual(["Sessions", "atlas"]);
  expect(within(sidebar).getAllByText(/^Work p[12]$/)).toHaveLength(2);
  expect(sidebar.querySelectorAll("[data-project-icon]")).toHaveLength(1);
});

test("Add everywhere brings it at once, and when the computer is back, each with its own state", async () => {
  const { page, open, user, laptop, shelf, comes, comesBack } = await start({
    office: [project("p1", "atlas", atlas)],
  });
  await open(/^atlas/);
  await user.click(page.getByRole("button", { name: "Add everywhere" }));
  await waitFor(() => expect(asked(laptop, "projects.bring")).toEqual([{ address }]));
  expect(page.getByText("When it is back")).toBeTruthy();
  expect(page.getByRole("button", { name: /^atlas/ }).textContent).toContain(
    "Coming to laptop, shelf",
  );
  const clone = { ...running(), url: address };
  await act(async () => laptop.replyTo("projects.bring", result({ clone: clone.id })));
  await act(async () => changed(laptop, [{ ...clone, phase: "receiving", percent: 40 }]));
  expect((await page.findAllByText("Downloading")).length).toBeGreaterThan(0);
  await comes(laptop, project("p9", "atlas", atlas));
  await waitFor(() =>
    expect(page.getByRole("button", { name: /^atlas/ }).textContent).toBe(
      "atlasoffice, laptop · Coming to shelf",
    ),
  );
  await comesBack();
  await waitFor(() => expect(asked(shelf, "projects.bring")).toEqual([{ address }]));
});

test("a failure says why at the computer, and Try again asks once more", async () => {
  const { page, open, user, laptop } = await start({ office: [project("p1", "atlas", atlas)] });
  await open(/^atlas/);
  await user.click(page.getByRole("button", { name: "Add atlas on laptop" }));
  await waitFor(() => expect(asked(laptop, "projects.bring")).toHaveLength(1));
  await act(async () =>
    laptop.replyTo("projects.bring", {
      outcome: "error",
      code: "clone_failed",
      message: "The disk is full.",
    } as never),
  );
  expect((await page.findByRole("alert")).textContent).toBe("The disk is full.");
  expect(page.getByText("· Not added on laptop", { exact: false })).toBeTruthy();
  await user.click(page.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(asked(laptop, "projects.bring")).toHaveLength(1));
  expect(page.queryByRole("alert")).toBeNull();
  await user.click(page.getByRole("button", { name: "Cancel" }));
  expect(page.getByRole("button", { name: "Add atlas on laptop" })).toBeTruthy();
});

test("reopening without a folder shows the other computer’s failed clone in the sidebar", async () => {
  const { office, laptop, user } = await start({ controlClones: true });
  const clone = { ...refused(2), url: address };
  localStorage.setItem(
    "whaleshark.projects-to-bring",
    JSON.stringify([
      { machine: forgeId, key: atlas.sharedKey, name: "atlas", what: { address }, clone: clone.id },
    ]),
  );
  await act(async () => {
    office.replyTo("clones.subscribe", result({ clones: [{ ...refused(), url: address }] }));
    laptop.replyTo("clones.subscribe", result({ clones: [clone] }));
    closeSettings();
  });
  const notice = within(await screen.findByRole("region", { name: "atlas on laptop" }));
  expect(notice.getByRole("alert").textContent).toBe(clone.message);
  expect(notice.getByRole("button", { name: "Dismiss" })).toBeTruthy();
  await user.click(notice.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(asked(laptop, "projects.bring")).toEqual([{ address }]));
});

test("a failed clone that was to bring a project shows once, and is tried again in the way of its computer", async () => {
  const { page, open, user, laptop } = await start({ office: [project("p1", "atlas", atlas)] });
  await open(/^atlas/);
  await user.click(page.getByRole("button", { name: "Add atlas on laptop" }));
  await waitFor(() => expect(asked(laptop, "projects.bring")).toHaveLength(1));
  const clone = { ...running(), url: address };
  await act(async () => laptop.replyTo("projects.bring", result({ clone: clone.id })));
  await act(async () => changed(laptop, [clone]));
  await act(async () => changed(laptop, [{ ...refused(), url: address }]));
  expect((await page.findByRole("alert")).textContent).toBe("Git could not finish.");
  expect(page.queryByRole("region", { name: /^Clone of/ })).toBeNull();
  await user.click(page.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(asked(laptop, "projects.bring")).toHaveLength(1));
  expect(asked(laptop, "projects.clone")).toEqual([]);
});

test("the input method can accept and cancel candidates before saving a folder name", async () => {
  const { user, office, menu, page } = await start({ office: [project("p1", "atlas", atlas)] });
  await menu("atlas", "Rename");
  const field = page.getByRole("textbox", { name: "Folder name" });
  await user.clear(field);
  await user.type(field, "東京");
  for (const init of [{ isComposing: true }, { keyCode: 229 }]) {
    for (const key of ["Enter", "Escape"]) {
      fireEvent.keyDown(field, { key, ...init });
      expect(asked(office, "projects.rename")).toEqual([]);
      expect(document.activeElement).toBe(field);
    }
  }
  await user.keyboard("駅{Enter}");
  expect(asked(office, "projects.rename")).toEqual([{ id: "p1", name: "東京駅" }]);
});

test("a new name goes to every connected computer that has the project", async () => {
  const { user, office, laptop, menu, page } = await start({
    office: [project("p1", "atlas", atlas)],
    laptop: [project("p2", "atlas", atlas)],
  });
  await menu("atlas", "Rename");
  const field = page.getByRole("textbox", { name: "Folder name" });
  await user.clear(field);
  await user.type(field, "Maps{Enter}");
  expect(asked(office, "projects.rename")).toEqual([{ id: "p1", name: "Maps" }]);
  expect(asked(laptop, "projects.rename")).toEqual([{ id: "p2", name: "Maps" }]);
});

test("joining two pinned folders keeps the earlier position and Unpin clears both", async () => {
  const notes = { sharedKey: "folder:notes" };
  const { office, laptop, comes, menu, page } = await start({
    office: [project("a", "notes", { ...notes, apart: true }), project("c", "atlas")],
    laptop: [project("b", "notes", { ...notes, apart: true })],
  });
  act(() => writeSavedSetting("sidebar.pinnedFolders", ["project:b", "project:c", "project:a"]));
  await comes(office, project("a", "notes", notes));
  await comes(laptop, project("b", "notes", notes));
  await waitFor(() =>
    expect(
      page
        .getAllByRole("button", { name: /^Actions for / })
        .map((b) => b.getAttribute("aria-label")),
    ).toEqual(["Actions for notes", "Actions for atlas"]),
  );
  await menu("notes", "Unpin");
  expect(readSavedSetting("sidebar.pinnedFolders")).toEqual(["project:c"]);
});

test("only projects joined by name can be kept apart, and that can be taken back", async () => {
  const notes = { sharedKey: "folder:notes" };
  const { user, office, laptop, menu, page, comes } = await start({
    office: [project("p1", "notes", notes), project("p2", "atlas", atlas)],
    laptop: [project("p1", "notes", notes), project("p2", "atlas", atlas)],
  });
  await user.click(page.getByRole("button", { name: "Actions for atlas" }));
  await screen.findByRole("menuitem", { name: "Rename" });
  expect(screen.queryByRole("menuitem", { name: "These are different folders" })).toBeNull();
  await user.keyboard("{Escape}");
  await menu("notes", "These are different folders");
  expect(asked(office, "projects.setApart")).toEqual([{ project: "p1", apart: true }]);
  await comes(office, project("p1", "notes", { ...notes, apart: true }));
  await comes(laptop, project("p1", "notes", { ...notes, apart: true }));
  await waitFor(() => {
    const rows = page.getAllByRole("button", { name: /^notes/ });
    expect(rows.map((row) => row.textContent)).toEqual(["notesoffice", "noteslaptop"]);
  });
  await user.click(page.getAllByRole("button", { name: "Actions for notes" })[1]!);
  await user.click(await screen.findByRole("menuitem", { name: "These are the same folder" }));
  expect(asked(laptop, "projects.setApart").at(-1)).toEqual({ project: "p1", apart: false });
});

const removal = {
  sessions: 2,
  running: 0,
  terminals: 0,
  automations: 0,
  variables: 0,
  worktrees: 0,
  kept: { count: 0, listed: [] },
};

test("a second copy requires a new removal choice even when the counts match", async () => {
  const { user, office, laptop, menu, comes, workspace } = await start({
    laptop: [project("p1", "atlas", atlas)],
  });
  await menu("atlas", "Remove folder…");
  await act(async () => laptop.replyTo("projects.removal", result(removal)));
  await screen.findByText(/^2 sessions will be deleted/);
  await comes(office, project("p1", "atlas", atlas));
  await waitFor(() => expect(workspace.source.getState()?.projects).toHaveLength(2));
  const answerOffice = async () => {
    if (office.waiting().includes("projects.removal"))
      await act(async () => office.replyTo("projects.removal", result(removal)));
  };
  await answerOffice();
  await user.click(screen.getByRole("button", { name: "Remove folder" }));
  await answerOffice();
  expect(asked(office, "projects.remove")).toEqual([]);
  expect(screen.getByRole("checkbox", { name: /^office/ })).toBeTruthy();
});

test("Remove here closes when another project replaces the one on that computer", async () => {
  const { office, open, menu, workspace } = await start({
    office: [project("p1", "atlas", atlas)],
    laptop: [project("p1", "atlas", atlas)],
  });
  await open(/^atlas/);
  await menu("atlas on office", "Remove here…");
  await act(async () => office.replyTo("projects.removal", result(removal)));
  await screen.findByText(/^2 sessions will be deleted/);
  await act(async () =>
    office.changed(1, "e", 1, 3, [
      { kind: "project", id: "p1", seq: 2, data: { removed: true } },
      { ...project("p2", "atlas", atlas), seq: 3 },
    ]),
  );
  await waitFor(() =>
    expect(workspace.source.getState()?.projects.some(({ id }) => id === "local/p2")).toBe(true),
  );
  expect(asked(office, "projects.removal")).toEqual([]);
  expect(screen.queryByRole("dialog", { name: 'Remove "atlas"?' })).toBeNull();
});

test("removing asks from which computers, and counts only for those chosen", async () => {
  const { user, office, laptop, menu } = await start({
    office: [project("p1", "atlas", atlas), sessionEntity("s1", 1)],
    laptop: [project("p1", "atlas", atlas)],
  });
  await menu("atlas", "Remove folder…");
  const dialog = within(await screen.findByRole("dialog", { name: 'Remove "atlas"?' }));
  const remove = dialog.getByRole<HTMLButtonElement>("button", { name: "Remove folder" });
  expect(remove.disabled).toBe(true);
  expect(asked(office, "projects.removal")).toEqual([]);
  await user.click(dialog.getByRole("checkbox", { name: /^laptop/ }));
  await act(async () => laptop.replyTo("projects.removal", result(removal)));
  expect(dialog.getByText(/^2 sessions will be deleted/)).toBeTruthy();
  await user.click(remove);
  await act(async () => laptop.replyTo("projects.removal", result(removal)));
  await waitFor(() => expect(asked(laptop, "projects.remove")).toHaveLength(1));
  await act(async () => laptop.replyTo("projects.remove", result({})));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: 'Remove "atlas"?' })).toBeNull());
  expect(asked(office, "projects.remove")).toEqual([]);
});

test("a computer offers the projects of the others, one by one or all", async () => {
  const { user, laptop, page } = await start({
    office: [
      project("p1", "atlas", atlas),
      project("p2", "notes", { sharedKey: "folder:notes" }),
      project("p3", "alone"),
    ],
  });
  act(() => chooseScope(forgeId));
  const offers = within(await page.findByRole("region", { name: "On your other computers" }));
  expect(offers.getAllByRole("button").map(({ textContent }) => textContent)).toEqual([
    "Add all",
    "Add",
    "Add",
  ]);
  await user.click(offers.getByRole("button", { name: "Add all" }));
  await waitFor(() =>
    expect(asked(laptop, "projects.bring")).toEqual([{ address }, { folder: "notes" }]),
  );
});

test("a clone goes to the ticked computers too, and the ticks are remembered", async () => {
  const { user, office, laptop } = await start();
  act(() => openAddProject("projects", "local"));
  const form = () => within(screen.getByRole("dialog", { name: "Add folder" }));
  const tick = (name: RegExp) => form().getByRole("checkbox", { name });
  expect(tick(/^laptop/).getAttribute("aria-checked")).toBe("true");
  expect(tick(/^shelf/).getAttribute("aria-checked")).toBe("false");
  expect(form().queryByRole("checkbox", { name: /^office/ })).toBeNull();
  await user.click(tick(/^shelf/));
  await user.type(form().getByRole("textbox", { name: /owner\/name on GitHub/ }), address);
  await user.click(form().getByRole("button", { name: /^Clone / }));
  await act(async () => office.replyTo("projects.clone", result({ clone: running().id })));
  await waitFor(() => expect(asked(laptop, "projects.bring")).toEqual([{ address }]));
  expect(JSON.parse(localStorage.getItem("whaleshark.projects-to-bring")!)).toMatchObject([
    { machine: forgeId, key: atlas.sharedKey },
    { machine: anvilId, key: atlas.sharedKey },
  ]);
  expect(JSON.parse(localStorage.getItem("whaleshark.projects-also-on")!)).toEqual({
    [anvilId]: true,
  });
});

test("only the computer with the missing folder gets the picker and the change", async () => {
  const { user, laptop, office, open } = await start({
    office: [project("p1", "atlas", atlas)],
    laptop: [project("p2", "atlas", atlas)],
    relocate: true,
  });
  await open(/^atlas/);
  expect(asked(office, "projects.missing")).toEqual([]);
  expect(asked(laptop, "projects.missing")).toEqual([{ project: "p2" }]);
  await act(async () => laptop.replyTo("projects.missing", result({ missing: true })));
  await user.click(await screen.findByRole("button", { name: "Choose another place" }));
  await waitFor(() => expect(laptop.waiting()).toContain("folders.list"));
  await act(async () =>
    laptop.replyTo(
      "folders.list",
      result({
        path: "/work/new",
        home: "/work/new",
        parent: "/work",
        entries: [{ name: "guide", git: true, link: false, readable: true }],
        truncated: false,
      }),
    ),
  );
  await user.click(await screen.findByRole("option", { name: /guide/ }));
  await user.click(await screen.findByRole("button", { name: "Use this folder" }));
  expect(asked(laptop, "projects.relocate")).toEqual([{ project: "p2", path: "/work/new/guide" }]);
  expect(asked(office, "folders.list")).toEqual([]);
  expect(asked(office, "projects.relocate")).toEqual([]);
  await act(async () =>
    laptop.replyTo("projects.relocate", result({ warning: "", confirm: "", missing: [] })),
  );
  expect(screen.queryByText("Choose another place")).toBeNull();
});
