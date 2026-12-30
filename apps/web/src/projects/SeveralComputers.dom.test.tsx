import type { Entity, SavedSetting } from "@whaleshark/protocol";
import {
  folderArchiveFeature,
  folderPinsFeature,
  folderOrderFeature,
  gitHubRepositoriesFeature,
  newFolderFeature,
  savedSettingsFeature,
  sharedProjectsFeature,
  projectRelocationFeature,
  sessionFolderRecoveryFeature,
} from "@whaleshark/protocol";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import type { DesktopServer } from "../desktop";
import { ready } from "../sessions";
import { closeSettings, openAddProject, openSettings } from "../shell";
import { readSavedSetting, writeSavedSetting } from "../saved-settings";
import { chooseScope } from "../settings";
import { createWorkspace, renderApp } from "../test/app";
import { openSession } from "../test/agents";
import { turnEndItem, userItem } from "../test/timeline";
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
import { restoreRealTimers } from "../test/timers";
import { resetAlsoOn } from "./also-on";

const features = [
  folderArchiveFeature,
  folderPinsFeature,
  folderOrderFeature,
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
  recover = false,
  controlClones = false,
  share = false,
} = {}) {
  resetAlsoOn();
  const states = [
    connectedState(1, "1", [...features, ...(share ? [savedSettingsFeature] : [])]),
    connectedState(
      1,
      "1",
      [
        ...features,
        ...(share ? [savedSettingsFeature] : []),
        ...(relocate ? [projectRelocationFeature] : []),
        ...(recover ? [sessionFolderRecoveryFeature] : []),
      ],
      forgeId,
    ),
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

test("the folder list shows the mark of a folder that lives only on the laptop", async () => {
  const { page } = await start({
    laptop: [
      project("p1", "atlas", { ...atlas, icon: "", folderMark: { kind: "emoji", value: "🌐" } }),
    ],
  });
  expect(page.getByText("🌐")).toBeTruthy();
});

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

test.each(["Move up", "Manual"])(
  "%s on one computer keeps the other computer's folders in place",
  async (action) => {
    const { user, menu, page } = await start({
      office: [project("d", "desk"), project("c", "cafe")],
      laptop: [project("a", "atlas"), project("b", "book")],
    });
    act(() => {
      writeSavedSetting("sidebar.pinnedFolders", ["project:d"]);
      chooseScope(forgeId);
    });
    if (action === "Manual") await user.click(page.getByRole("button", { name: action }));
    else await menu("book", action);
    const names =
      action === "Manual" ? ["desk", "atlas", "book", "cafe"] : ["desk", "book", "atlas", "cafe"];
    expect(readSavedSetting("sidebar.folderOrderMode")).toBe("manual");
    expect(readSavedSetting("sidebar.folderOrder")).toEqual(
      names.map((name) => "project:" + name[0]),
    );
    act(() => chooseScope(null));
    expect(
      page.getAllByRole("button", { name: /^Actions for / }).map((row) => row.ariaLabel),
    ).toEqual(names.map((name) => "Actions for " + name));
  },
);

test("adding a remote updates the saved folder key without another move", async () => {
  const { office, comes, menu } = await start({
    office: [project("a", "atlas", { sharedKey: "folder:atlas" }), project("c", "cafe")],
  });
  await menu("atlas", "Move down");
  expect(readSavedSetting("sidebar.folderOrder")).toEqual([
    "project:c",
    "project:a\nshared:folder:atlas",
  ]);
  await comes(office, project("a", "atlas", atlas));
  await waitFor(() =>
    expect(readSavedSetting("sidebar.folderOrder")).toEqual([
      "project:c",
      "project:a\nshared:" + atlas.sharedKey,
    ]),
  );
});

const orderName = "sidebar.folderOrder";
const orderAt = (ids: string, ago: number): SavedSetting => ({
  name: orderName,
  value: Array.from(ids, (id) => "project:" + id),
  stamp: { at: Date.now() - ago, count: 0, by: "aaaaaaaaaaaa-bbbbbbbb" },
});
const kept = (order: SavedSetting) =>
  localStorage.setItem("whaleshark.setting." + orderName, JSON.stringify(order));
const quiet = () => act(() => vi.advanceTimersByTimeAsync(1000));
const shares = async (fake: FakeServer, ...settings: SavedSetting[]) => {
  fake.replyTo("savedSettings.subscribe", result({ settings }));
  await quiet();
};

/** The app with both computers sharing settings, and the folder orders that each was sent. */
async function startSharing(folders: { office?: Entity[]; laptop?: Entity[] }) {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  onTestFinished(restoreRealTimers);
  writeSavedSetting("sidebar.folderOrderMode", "manual");
  const started = await start({ ...folders, share: true });
  const [office, laptop] = [started.office, started.laptop].map((fake) => {
    const orders: SavedSetting[] = [];
    const ask = fake.server.request.bind(fake.server);
    const request: DesktopServer["request"] = (method, params, options) => {
      if (method !== "savedSettings.put") return ask(method, params, options);
      const { settings } = params as { settings: SavedSetting[] };
      orders.push(...settings.filter(({ name }) => name === orderName));
      return Promise.resolve(result({ refused: [] }));
    };
    vi.spyOn(fake.server, "request").mockImplementation(request);
    return orders;
  });
  return { ...started, sent: { office: office!, laptop: laptop! } };
}
const named = (...names: string[]) =>
  names.map((name) => project(name[0]!, name, { path: "/work/" + name }));
type Page = Awaited<ReturnType<typeof start>>["page"];
const listed = (page: Page) =>
  page
    .getAllByRole("button", { name: /^Actions for / })
    .map((row) => row.ariaLabel?.at("Actions for ".length))
    .join("");

test("a device that was away shows a new folder last and takes the newer order", async () => {
  kept(orderAt("abc", 100_000));
  const { office, page, sent } = await startSharing({
    office: named("atlas", "book", "cafe", "new"),
  });
  expect(listed(page)).toBe("abcn");
  const newer = orderAt("ncba", 50_000);
  await shares(office, newer);
  expect(listed(page)).toBe("ncba");
  expect(readSavedSetting(orderName)).toEqual(newer.value);
  expect(sent.office).toEqual([]);
});

test("a corrected identity loses to a newer order on a computer that connects last", async () => {
  const old = orderAt("abc", 100_000);
  kept(old);
  const { office, laptop, page, comes, sent } = await startSharing({
    office: named("atlas", "book", "cafe", "new"),
  });
  await shares(office, old);
  expect(sent.office).toEqual([]);
  await comes(office, project("a", "atlas", atlas));
  await quiet();
  expect(sent.office).toHaveLength(1);
  const [corrected] = sent.office;
  expect(corrected!.value).toEqual([
    "project:a\nshared:" + atlas.sharedKey,
    "project:b",
    "project:c",
  ]);
  expect(corrected!.stamp).toMatchObject({ at: old.stamp.at, count: 0 });
  const newer = orderAt("ncba", 50_000);
  await shares(laptop, newer);
  expect(listed(page)).toBe("ncba");
  expect(sent.office.at(-1)!.stamp.at).toBe(newer.stamp.at);
  for (const { stamp } of sent.laptop) expect(stamp.at).toBe(newer.stamp.at);
});

test("a new folder sends nothing until a move, which saves everything once", async () => {
  const order = orderAt("cba", 100_000);
  kept(order);
  const { office, laptop, page, menu, user, sent } = await startSharing({
    office: named("zoo", "atlas", "book"),
    laptop: named("cafe", "new"),
  });
  await shares(office, order);
  await shares(laptop, order);
  expect(listed(page)).toBe("cbanz");
  await user.click(page.getByRole("button", { name: "Automatic" }));
  await user.click(page.getByRole("button", { name: "Manual" }));
  await quiet();
  expect(sent).toEqual({ office: [], laptop: [] });
  await menu("zoo", "Move up");
  const moved = Array.from("cbazn", (id) => "project:" + id);
  await quiet();
  for (const orders of [sent.office, sent.laptop])
    expect(orders.map(({ value }) => value)).toEqual([moved]);
  expect(sent.office[0]!.stamp.at).toBeGreaterThan(order.stamp.at);
});

test("the joined row and sidebar share one position when moving on a single computer", async () => {
  const at = (id: string) => sessionEntity("work-" + id, 1, { project: id });
  const { menu, page } = await start({
    office: [project("a", "atlas", atlas), at("a"), project("c", "cafe"), at("c")],
    laptop: [project("b", "atlas", atlas), at("b"), project("d", "desk"), at("d")],
  });
  act(() => {
    writeSavedSetting("sidebar.grouping", "project");
    writeSavedSetting("sidebar.folderOrder", [
      "project:b",
      "project:gone",
      "project:c",
      "project:a",
      "project:d",
    ]);
    writeSavedSetting("sidebar.folderOrderMode", "manual");
  });
  const headingNames = () =>
    within(screen.getByRole("complementary", { name: "Sidebar", hidden: true }))
      .getAllByRole("heading", { hidden: true })
      .map((heading) => heading.textContent);
  expect(headingNames()).toEqual(["Sessions", "atlas", "cafe", "desk"]);
  act(() => chooseScope(forgeId));
  await menu("atlas", "Move down");
  expect(headingNames()).toEqual(["Sessions", "desk", "cafe", "atlas"]);
  expect(readSavedSetting("sidebar.folderOrder")).toEqual([
    "project:d",
    "project:gone",
    "project:c",
    "project:b\nshared:" + atlas.sharedKey,
  ]);
  act(() => chooseScope(null));
  expect(
    page
      .getAllByRole("button", { name: /^Actions for / })
      .map((button) => button.getAttribute("aria-label")),
  ).toEqual(["Actions for desk", "Actions for cafe", "Actions for atlas"]);
  await menu("atlas", "Move up");
  expect(headingNames()).toEqual(["Sessions", "desk", "atlas", "cafe"]);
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

test("a joined folder under a computer scope archives on every member, never individually", async () => {
  const { user, office, laptop, menu, open, page } = await start({
    office: [project("p1", "atlas", atlas)],
    laptop: [project("p2", "atlas", atlas)],
  });
  await open(/^atlas/);
  await user.click(page.getByRole("button", { name: "Actions for atlas on office" }));
  await screen.findByRole("menuitemcheckbox", { name: "Variables" });
  expect(screen.queryByRole("menuitem", { name: /Remove here|Archive folder/ })).toBeNull();
  await user.keyboard("{Escape}");
  act(() => chooseScope(forgeId));
  await page.findByRole("button", { name: "Actions for atlas" });
  await menu("atlas", "Archive folder");
  expect(asked(office, "projects.setArchived")).toEqual([{ id: "p1", archived: true }]);
  expect(asked(laptop, "projects.setArchived")).toEqual([{ id: "p2", archived: true }]);
  expect(asked(office, "projects.remove")).toEqual([]);
  expect(asked(laptop, "projects.remove")).toEqual([]);
});

test("only the last member moves the joined folder under Archived", async () => {
  const { office, laptop, comes, page } = await start({
    office: [project("p1", "atlas", atlas)],
    laptop: [project("p2", "atlas", atlas)],
  });
  await comes(office, project("p1", "atlas", { ...atlas, archived: true }));
  expect(page.queryByRole("region", { name: "Archived" })).toBeNull();
  await comes(laptop, project("p2", "atlas", { ...atlas, archived: true }));
  const section = within(await page.findByRole("region", { name: "Archived" }));
  expect(section.getByRole("button", { name: /^atlas/ }).textContent).toContain("office, laptop");
  expect(section.getByRole("button", { name: "Bring back" })).toBeTruthy();
});

test("a partial restore keeps its error and a one-press retry in the active list", async () => {
  const { user, office, laptop, page, comes } = await start({
    office: [project("p1", "atlas", { ...atlas, archived: true })],
    laptop: [project("p2", "atlas", { ...atlas, archived: true })],
  });
  const method = "projects.setArchived";
  const restore = () => user.click(page.getByRole("button", { name: "Bring back" }));
  await restore();
  expect(asked(office, method)).toEqual([{ id: "p1", archived: false }]);
  expect(asked(laptop, method)).toEqual([{ id: "p2", archived: false }]);
  await comes(laptop, project("p2", "atlas", atlas));
  await act(async () => {
    laptop.replyTo(
      method,
      result({ project: { id: "p2", ...project("p2", "atlas", atlas).data } }),
    );
    office.replyTo(method, { outcome: "error", code: "not_allowed", message: "Disk full." });
  });
  await waitFor(() => expect(page.queryByRole("region", { name: "Archived" })).toBeNull());
  expect(page.getByRole("alert").textContent).toContain(
    "Brought back on laptop. office — Disk full.",
  );
  await restore();
  expect(asked(office, method)).toEqual([{ id: "p1", archived: false }]);
  expect(asked(laptop, method)).toEqual([{ id: "p2", archived: false }]);
});

test("a computer offers the projects of the others, one by one or all", async () => {
  const { user, laptop, page } = await start({
    office: [
      project("p1", "atlas", { ...atlas, icon: "", folderMark: { kind: "emoji", value: "🌍" } }),
      project("p2", "notes", { sharedKey: "folder:notes" }),
      project("p3", "alone"),
    ],
  });
  act(() => chooseScope(forgeId));
  const offers = within(await page.findByRole("region", { name: "On your other computers" }));
  expect(offers.getByText("🌍")).toBeTruthy();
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

test("recovery lists and accepts a folder only on the computer that owns the failed session", async () => {
  const { office, laptop, user } = await start({
    office: [project("p1", "atlas", atlas), sessionEntity("s", 1)],
    laptop: [project("p1", "atlas", atlas), sessionEntity("s", 1, { state: "error" })],
    relocate: true,
    recover: true,
  });
  act(() => closeSettings());
  await openSession(forgeId + "/s");
  await waitFor(() => expect(laptop.waiting()).toContain("timeline.subscribe"));
  await act(async () =>
    laptop.replyTo(
      "timeline.subscribe",
      result({
        epoch: "e",
        seq: 2,
        reset: true,
        older: false,
        items: [userItem(1), turnEndItem(2, "failed")],
      }),
    ),
  );
  await waitFor(() => expect(laptop.waiting()).toContain("projects.missing"));
  await act(async () => laptop.replyTo("projects.missing", result({ missing: true })));
  await user.click(await screen.findByRole("button", { name: "Choose another place" }));
  await waitFor(() => expect(laptop.waiting()).toContain("folders.list"));
  await act(async () =>
    laptop.replyTo(
      "folders.list",
      result({
        path: "/home/lee",
        home: "/home/lee",
        parent: "/home",
        truncated: false,
        entries: [{ name: "moved", git: true, link: false, readable: true }],
      }),
    ),
  );
  const list = screen.getByRole("listbox");
  act(() => list.focus());
  await user.keyboard("{ArrowDown}{Enter}");
  expect(asked(laptop, "projects.relocate")).toEqual([{ project: "p1", path: "/home/lee/moved" }]);
  await act(async () =>
    laptop.replyTo(
      "projects.relocate",
      result({ warning: "", confirm: "", missing: [{ folder: "/gone/tree" }] }),
    ),
  );
  expect(await screen.findByRole("button", { name: "Resume" })).toBeTruthy();
  expect(screen.getByText(/Worktrees not found: \/gone\/tree/)).toBeTruthy();
  for (const method of ["projects.missing", "projects.relocate", "folders.list", "sessions.send"])
    expect(asked(office, method)).toEqual([]);
});
