import { writeSavedSetting } from "../saved-settings";
import {
  agentUpdateChecksFeature,
  folderPinsFeature,
  newFolderFeature,
  projectPlacesFeature,
  gitHubRepositoriesFeature,
  settingsEntityId,
  sharedProjectsFeature,
  type Entity,
  type MethodName,
} from "@whaleshark/protocol";
import { act, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test } from "vite-plus/test";
import { currentView, getHistory, showView } from "../history";
import { noteAdded } from "../machines";
import { openSettings } from "../shell";
import { gettingStartedDone } from "../start";
import { sampleSetup } from "../test/agents";
import { createWorkspace, renderApp } from "../test/app";
import { fakeMachines, forgeId, localSummary, sshSummary } from "../test/machines";
import {
  agent,
  connectedState,
  fakeServer,
  flush,
  machine,
  result,
  type FakeServer,
} from "../test/server";

beforeEach(() => localStorage.clear());

const features = [
  agentUpdateChecksFeature,
  folderPinsFeature,
  projectPlacesFeature,
  sharedProjectsFeature,
  newFolderFeature,
  gitHubRepositoriesFeature,
];
const address = "https://github.com/acme/atlas.git";
const atlas: Entity = {
  kind: "project",
  id: "p1",
  seq: 1,
  data: {
    name: "atlas",
    path: "/work/atlas",
    trust: "ask",
    address,
    sharedKey: "github.com/acme/atlas",
  },
};
const signedOut = { ...agent("other", "Other"), state: "signed-out", setup: sampleSetup };
const unsure = { ...agent("fourth", "Fourth"), signInUnknown: true };
const missing = { ...agent("third", "Third"), state: "missing" };

const folder = (name: string) => ({ path: `/home/ada/${name}`, repository: true, used: null });

/** An app that is on laptop, and can add the computer office. */
function start({ client = false, fresh = false } = {}) {
  const here = connectedState(1, "1", features);
  const there = connectedState(1, "1", features, forgeId);
  const laptop = fakeServer(here);
  const office = fakeServer(there);
  const own = client ? [] : [localSummary(here, { name: "laptop" })];
  const machines = fakeMachines(own);
  machines.part.server = (id) => (id === forgeId ? office : laptop).server;
  const desktop = {
    machines: machines.part,
    server: laptop.server,
    ...(client && { localServer: false }),
  };
  const { user } = renderApp({ workspace: createWorkspace(desktop), desktop, fresh });
  machines.mocks.save.mockImplementation(async () => {
    machines.set([...own, sshSummary(forgeId, "office")]);
    return { ok: true, id: forgeId };
  });
  const listed = (fake: FakeServer, name: string, entities: Entity[] = []) =>
    waitFor(() => expect(fake.waiting()).toContain("directory.subscribe")).then(() =>
      act(async () => {
        fake.subscribed(1, {
          epoch: "e",
          seq: 1,
          reset: true,
          entities: [machine(name, 1), ...entities],
        });
        await flush();
      }),
    );
  const connects = async (entities: Entity[] = []) => {
    await act(async () =>
      machines.set([...own, sshSummary(forgeId, "office", undefined, { state: there })]),
    );
    await listed(office, "office", entities);
  };
  const add = async () => {
    await user.type(await screen.findByRole("textbox", { name: "Host" }), "office.example");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Host" })).toBeNull());
  };
  const answers = async (method: MethodName, value: object) => {
    await waitFor(() => expect(office.waiting()).toContain(method));
    await act(async () => {
      office.replyTo(method, result(value));
      await flush();
    });
  };
  return { user, laptop, office, listed, connects, add, answers };
}

const page = async () => within(await screen.findByRole("dialog", { name: "office is ready" }));
const noPage = () => expect(screen.queryByRole("dialog", { name: "office is ready" })).toBeNull();

const asked = (fake: FakeServer, method: string) =>
  fake.requests.filter((request) => request.method === method).map(({ params }) => params);

async function addOffice(entities: Entity[] = []) {
  const app = start();
  await app.listed(app.laptop, "laptop", entities);
  act(() => openSettings("connections"));
  await app.user.click(await screen.findByRole("button", { name: "Add a connection…" }));
  await app.add();
  noPage();
  await app.connects();
  return { ...app, page: await page() };
}

test("a computer that was added says once that it is ready, and Done closes the page", async () => {
  const { page, user, connects } = await addOffice();
  expect(page.getByRole("heading", { name: "office is ready" })).toBe(document.activeElement);
  expect(page.getByText("Agents work on office, also when this computer is off.")).toBeTruthy();
  await user.click(page.getByRole("button", { name: "Done" }));
  await waitFor(noPage);
  await connects().catch(() => {});
  noPage();
});

test("each agent there is ready or has what gets it ready, and those that are missing wait behind a button", async () => {
  const { page, answers, user } = await addOffice();
  await answers("agents.list", { agents: [agent("fake", "Fake"), signedOut, unsure, missing] });
  expect(page.getByRole("group", { name: "Fake" }).textContent).toContain("Ready");
  const other = within(page.getByRole("group", { name: "Other" }));
  expect(other.getByRole("button", { name: /Sign in/ })).toBeTruthy();
  expect(page.getByRole("group", { name: "Fourth" }).textContent).toContain("Installed");
  expect(page.queryByRole("group", { name: "Third" })).toBeNull();
  await user.click(page.getByRole("button", { name: "More agents" }));
  expect(page.getByRole("group", { name: "Third" })).toBeTruthy();
});

test("a ready agent has no command preview for an optional update without a button", async () => {
  const { page, answers } = await addOffice();
  await answers("agents.list", {
    agents: [
      {
        ...agent("fake", "Fake"),
        setup: sampleSetup,
        version: "2.5.1",
        release: { latestVersion: "2.6.7", checkedAt: 1000, newer: true },
      },
    ],
  });
  const row = within(page.getByRole("group", { name: "Fake" }));
  expect(row.getByText("Ready")).toBeTruthy();
  expect(row.queryByRole("button", { name: "Update Fake" })).toBeNull();
  expect(row.queryByText("What will run")).toBeNull();
});

test("folder suggestions follow a changed pin order while the page stays open", async () => {
  const { page } = await addOffice([
    atlas,
    {
      kind: "project",
      id: "n",
      seq: 1,
      data: { name: "notes", path: "/work/notes", trust: "ask", sharedKey: "folder:notes" },
    },
  ]);
  const atlasButton = await page.findByRole("button", { name: "Add atlas" });
  const notes = page.getByRole("button", { name: "Add notes" });
  const buttons = () => page.getAllByRole("button", { name: /^Add (atlas|notes)$/ });
  expect(buttons()).toEqual([atlasButton, notes]);
  act(() => writeSavedSetting("sidebar.pinnedFolders", ["shared:folder:notes"]));
  expect(buttons()).toEqual([notes, atlasButton]);
});

test("a project of another computer is brought with Add", async () => {
  const { page, office, user } = await addOffice([atlas]);
  expect(asked(office, "projects.bring")).toEqual([]);
  await user.click(await page.findByRole("button", { name: "Add atlas" }));
  await waitFor(() => expect(asked(office, "projects.bring")).toEqual([{ address }]));
  expect(page.queryByRole("button", { name: "Add atlas" })).toBeNull();
});

test("a folder where agents worked before becomes a project with Add, and a refusal stays in its row", async () => {
  const { page, office, answers, user } = await addOffice();
  await answers("projects.places", {
    home: "/home/ada",
    usual: "/home/ada/projects",
    before: [folder("harbor"), folder("quarry")],
    inUsual: [],
    complete: true,
  });
  await user.click(await page.findByRole("button", { name: "Add harbor" }));
  await waitFor(() => expect(asked(office, "projects.add")).toHaveLength(1));
  await act(async () =>
    office.replyTo("projects.add", {
      outcome: "error",
      code: "invalid",
      message: "The folder is gone.",
    }),
  );
  expect((await page.findByRole("alert")).textContent).toBe("The folder is gone.");
  await user.click(page.getByRole("button", { name: "Add harbor" }));
  await waitFor(() => expect(asked(office, "projects.add")).toHaveLength(1));
  const added: Entity["data"] = { name: "harbor", path: "/home/ada/harbor", trust: "ask" };
  await act(async () => {
    office.replyTo("projects.add", result({ project: "p2" }));
    office.changed(1, "e", 1, 2, [{ kind: "project", id: "p2", seq: 2, data: added }]);
  });
  expect((await page.findByText("Added")).closest("li")!.textContent).toContain("harbor");
  expect(page.queryByRole("alert")).toBeNull();
  expect(page.getByRole("button", { name: "Add quarry" })).toBeTruthy();
});

test("a folder of its own comes before a project that is known only by its name", async () => {
  const notes: Entity = {
    kind: "project",
    id: "p3",
    seq: 1,
    data: { name: "notes", path: "/work/notes", trust: "ask", sharedKey: "folder:notes" },
  };
  const { page, office, answers, user } = await addOffice([atlas, notes]);
  await page.findByRole("button", { name: "Add notes" });
  await answers("projects.places", {
    home: "/home/ada",
    usual: "/home/ada/projects",
    before: [folder("notes"), folder("atlas")],
    inUsual: [],
    complete: true,
  });
  expect(page.getAllByRole("button", { name: "Add atlas" })).toHaveLength(2);
  await user.click(page.getByRole("button", { name: "Add notes" }));
  await waitFor(() => expect(asked(office, "projects.add")).toEqual([{ path: "/home/ada/notes" }]));
  expect(asked(office, "projects.bring")).toEqual([]);
});

test("Another folder opens Add folder, and closing that comes back to the page", async () => {
  const { page: ready, user } = await addOffice();
  await user.click(ready.getByRole("button", { name: "Another folder…" }));
  await waitFor(noPage);
  await screen.findByRole("dialog", { name: "Add folder" });
  await user.keyboard("{Escape}");
  expect((await page()).getByRole("heading", { name: "office is ready" })).toBeTruthy();
});

test("the page does not cover what the person went on to do", async () => {
  const { laptop, listed, connects } = start();
  await listed(laptop, "laptop");
  act(() => openSettings("general"));
  act(() => noteAdded(forgeId));
  await connects();
  noPage();
  act(() => openSettings("connections"));
  await page();
});

test("the first computer of an app without a server of its own gets the page too", async () => {
  const { add, connects } = start({ client: true });
  await add();
  await connects();
  expect((await page()).getByRole("heading", { name: "office is ready" })).toBeTruthy();
});

test("the first computer shows how much agents may do there, and changes it for that computer", async () => {
  const { add, connects, office, user } = start({ client: true });
  await add();
  await connects([
    {
      kind: "settings",
      id: settingsEntityId,
      seq: 1,
      data: { defaultPermissionMode: "full-access" },
    } as unknown as Entity,
  ]);
  const permissions = (await page()).getByRole("combobox", { name: "Permissions" });
  await waitFor(() => expect(permissions.textContent).toContain("Full access"));
  await user.click(permissions);
  await user.click(await screen.findByRole("option", { name: /^Ask/ }));
  await waitFor(() =>
    expect(asked(office, "settings.update")).toEqual([{ defaultPermissionMode: "ask" }]),
  );
});

test("a later computer says nothing about permissions", async () => {
  const { page } = await addOffice();
  expect(page.queryByText("Permissions")).toBeNull();
});

test("a first start with a new connection shows the page once, in place of Getting started", async () => {
  const { add, connects, user } = start({ client: true, fresh: true });
  await add();
  await connects();
  expect(await screen.findByRole("heading", { name: "office is ready" })).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Done" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(gettingStartedDone()).toBe(true);
  expect(currentView(getHistory()).kind).toBe("new");
});

test("in Getting started the page takes the place of the steps", async () => {
  const { add, connects, user } = start({ client: true });
  act(() => showView({ kind: "start" }));
  await screen.findByRole("dialog", { name: "Getting started" });
  expect(screen.queryByRole("navigation", { name: "Steps" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Continue" })).toBeNull();
  await user.click(await screen.findByRole("button", { name: /^Add a connection/ }));
  await add();
  await connects();
  expect(await screen.findByRole("heading", { name: "office is ready" })).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Done" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(currentView(getHistory()).kind).toBe("new");
  act(() => openSettings("connections"));
  noPage();
});
