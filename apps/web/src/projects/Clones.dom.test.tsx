import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { draftFor, uploaded } from "../composer/drafts";
import { createWorkspace } from "../machines/workspace";
import { getMemory, newSessionKey, remember } from "../new-session/memory";
import { unknownClone, type Clone, SourceProvider } from "../sessions";
import { createMockSource } from "../sessions/mock";
import { folder, link } from "../sessions/mock-folders";
import { createServerSource } from "../sessions/server-source";
import { ProjectsPage } from "../settings/ProjectsPage";
import { getOverlays, openAddProject, openSettings } from "../shell/overlays";
import { currentView, getHistory, renderApp, toggleSidebar } from "../test/app";
import { changed, done, input, refused, running } from "../test/clones";
import { machinesConnected } from "../test/connections";
import { fakeMachines, forgeId, localSummary, sshSummary } from "../test/machines";
import { connectedState, fakeServer, result, type FakeServer } from "../test/server";
import { restoreRealTimers } from "../test/timers";

const form = () => within(screen.getByRole("dialog", { name: "Add project" }));
const url = () => form().getByLabelText<HTMLInputElement>("Address of the repository");
const name = () => form().getByLabelText<HTMLInputElement>("Folder name");
const button = (name: string) => form().getByRole<HTMLButtonElement>("button", { name });
const where = () => form().getByRole("button", { name: /^Where/ });
const browse = () => button("Change the folder it goes in");
const picker = () => within(screen.getByRole("dialog", { name: "Choose where to clone" }));
const choose = () => picker().getByRole<HTMLButtonElement>("button", { name: "Use this folder" });
const change = (element: HTMLElement, value: string) =>
  fireEvent.change(element, { target: { value } });
const enter = (element: HTMLElement) => fireEvent.keyDown(element, { key: "Enter" });
const shortcut = (key: string) =>
  fireEvent.keyDown(document.activeElement!, { key, ctrlKey: true });
const card = (within_ = screen as Pick<typeof screen, "getByRole">) =>
  within(within_.getByRole("region", { name: `Clone of ${input.url}` }));
const folderListing = {
  path: input.parent,
  home: input.parent,
  parent: "/home",
  entries: [],
  truncated: false,
};
const newerEndings = Array.from({ length: 8 }, (_, i) => refused(10 - i));
const directory = { epoch: "e", seq: 1, reset: true, entities: [] };
const reveal = (fake: FakeServer) =>
  fake.changed(1, "e", 1, 2, [
    {
      kind: "project",
      id: done.project,
      seq: 2,
      data: { name: "repo", path: "/real/repo", trust: "ask" },
    },
  ]);
const started = (fake: FakeServer) => fake.replyTo("projects.clone", result({ clone: done.id }));
const refresh = async (fake: FakeServer, jobs: Clone[]) => act(async () => changed(fake, jobs));

async function desktop(subscribe = true) {
  const fake = fakeServer(connectedState(1, "0", [], "local"), true);
  const source = createServerSource(fake.server);
  renderApp({ source, desktop: {} });
  await act(async () => {});
  await act(async () => {
    fake.subscribed(1, directory);
    if (subscribe) fake.replyTo("clones.subscribe", result({ clones: [] }));
    openAddProject();
  });
  await act(async () => fake.replyTo("folders.list", result(folderListing)));
  shortcut("2");
  change(url(), " " + input.url + " ");
  return { fake, source };
}

test("an older server gets the folder and the name with the address, and refusals stay by their field", async () => {
  const { fake } = await desktop();
  expect(form().queryByRole("list", { name: "Your repositories" })).toBeNull();
  expect(fake.waiting()).not.toContain("forge.repositories");
  for (const [code, field] of [
    ["invalid_url", url],
    ["already_exists", name],
    ["not_allowed", browse],
    ["failed", null],
  ] as const) {
    enter(url());
    expect(fake.requests.findLast((r) => r.method === "projects.clone")?.params).toEqual(input);
    await act(async () =>
      fake.replyTo("projects.clone", { outcome: "error", code, message: "Refused " + code }),
    );
    const alert = form().getByRole("alert");
    expect(alert.textContent).toBe("Refused " + code);
    if (field) expect(field().getAttribute("aria-describedby")).toBe(alert.id);
    expect(url().value.trim()).toBe(input.url);
  }
  enter(url());
  await act(async () => fake.replyTo("projects.clone", { outcome: "failure", reason: "timeout" }));
  expect(form().getByRole("alert").textContent).toBe(unknownClone);
});

test("a wrong address or folder name is said and never sent, and another tab keeps what was typed", async () => {
  const { fake } = await desktop();
  change(url(), "https://user@host/repo.git");
  expect(document.getElementById(url().getAttribute("aria-describedby")!)?.textContent).toContain(
    "credential helper",
  );
  expect(form().queryByRole("button", { name: "Clone" })).toBeNull();
  change(url(), "host:other.git");
  fireEvent.click(where());
  change(name(), "a/b");
  fireEvent.click(button("Clone"));
  expect(document.getElementById(name().getAttribute("aria-describedby")!)?.textContent).toContain(
    "without a slash",
  );
  shortcut("1");
  expect(form().getByRole("listbox")).toBeTruthy();
  shortcut("2");
  expect(document.activeElement).toBe(url());
  expect([url().value, name().value]).toEqual(["host:other.git", "a/b"]);
  expect(fake.requests.some((r) => r.method === "projects.clone")).toBe(false);
});

test("the folder it goes in can be changed under Where, and Cancel there keeps it", async () => {
  const source = createMockSource({
    projects: [],
    sessions: [],
    folders: { home: "/u", root: folder({ u: folder({ link: link("/other") }), other: folder() }) },
  });
  const start = vi.spyOn(source, "startClone");
  renderApp({ source });
  await act(async () => openAddProject("elsewhere", undefined, "github"));
  const search = form().getByLabelText("Search your repositories, or paste an address");
  change(search, "host:team/repo");
  expect(where().getAttribute("aria-expanded")).toBe("false");
  expect(where().textContent).toContain("~/projects/repo");
  fireEvent.click(where());
  await act(async () => void fireEvent.click(browse()));
  const list = picker().getByRole("listbox");
  fireEvent.keyDown(list, { key: "ArrowDown" });
  await act(async () => enter(list));
  await act(async () => void fireEvent.click(choose()));
  expect(where().textContent).toContain("/other/repo");
  await act(async () => void fireEvent.click(browse()));
  await act(async () => void fireEvent.click(picker().getByRole("button", { name: "Cancel" })));
  expect(document.activeElement).toBe(browse());
  change(name(), "mine");
  expect(where().textContent).toContain("/other/mine");
  await act(async () => enter(search));
  expect(start).toHaveBeenCalledExactlyOnceWith({
    url: "host:team/repo",
    parent: "/other",
    name: "mine",
  });
});

test("a finished clone closes the dialog and is chosen in New session, with its draft kept", async () => {
  const { fake } = await desktop();
  const draft = draftFor(newSessionKey, "local");
  const chips = uploaded([{ id: "upload", name: "note", size: 1, kind: "file", mediaType: null }]);
  act(() => {
    remember({ project: "original", draft: "" });
    draft.update({ chips });
  });
  enter(url());
  await act(async () => started(fake));
  await refresh(fake, [done]);
  expect(getMemory().project).toBe("original");
  await act(async () => reveal(fake));
  expect(getMemory().project).toBe("p1");
  expect(draft.read().chips).toEqual(chips);
  expect(getOverlays()).toMatchObject({ addProject: null, settings: null });
  expect(currentView(getHistory())).toMatchObject({ kind: "new" });
  expect(screen.queryByRole("region", { name: /^Clone of/ })).toBeNull();
  expect(fake.waiting()).not.toContain("sessions.start");
});

test("a clone left alone shows its progress and Cancel in the sidebar, then its project is chosen", async () => {
  const { fake } = await desktop();
  enter(url());
  await act(async () => started(fake));
  await refresh(fake, [{ ...running(), phase: "receiving", percent: 40 }]);
  expect(card(form()).getByText("40%")).toBeTruthy();
  fireEvent.click(button("Close"));
  expect(fake.waiting()).not.toContain("clones.cancel");
  const sidebar = within(screen.getByRole("complementary", { name: "Sidebar" }));
  expect(card(sidebar).getByRole("progressbar").getAttribute("aria-valuenow")).toBe("40");
  expect(card(sidebar).getByText("Downloading")).toBeTruthy();
  const cancel = card(sidebar).getByRole<HTMLButtonElement>("button", { name: "Cancel" });
  fireEvent.click(cancel);
  expect(cancel.disabled).toBe(true);
  await act(async () =>
    fake.replyTo("clones.cancel", { outcome: "error", code: "failed", message: "Not stopped" }),
  );
  expect(card(sidebar).getByRole("alert").textContent).toBe("Not stopped");
  await act(async () => reveal(fake));
  await refresh(fake, [done]);
  expect(getMemory().project).toBe("p1");
  expect(sidebar.queryByRole("region", { name: /^Clone of/ })).toBeNull();
  await act(async () => openSettings("projects"));
  expect(screen.queryByRole("region", { name: /^Clone of/ })).toBeNull();
});

test("a clone that ends elsewhere does not change the project of a session being written", async () => {
  const { fake } = await desktop();
  enter(url());
  await act(async () => started(fake));
  fireEvent.click(button("Close"));
  act(() => {
    remember({ project: "original" });
    draftFor(newSessionKey, "local").update({ text: "mine" });
  });
  await act(async () => reveal(fake));
  await refresh(fake, [done]);
  expect(getMemory().project).toBe("original");
});

test("with the sidebar hidden, a running clone shows above the page", async () => {
  const { fake } = await desktop();
  fireEvent.click(button("Close"));
  act(() => toggleSidebar());
  await refresh(fake, [running()]);
  const shown = screen
    .getAllByRole("region", { name: /^Clone of/ })
    .filter((region) => !region.closest("[inert]"));
  expect(shown).toHaveLength(1);
});

test("a failure says why, and Try again starts the same clone and removes it", async () => {
  const { fake, source } = await desktop();
  enter(url());
  await act(async () => started(fake));
  await refresh(fake, [refused()]);
  fireEvent.click(button("Close"));
  const failed = () => card(within(screen.getByRole("complementary", { name: "Sidebar" })));
  expect(failed().getByRole("alert").textContent).toBe("Git could not finish.");
  fireEvent.click(failed().getByRole("button", { name: "Try again" }));
  expect(fake.requests.findLast((r) => r.method === "projects.clone")?.params).toEqual(input);
  await act(async () =>
    fake.replyTo("projects.clone", { outcome: "error", code: "failed", message: "Too many" }),
  );
  expect(
    failed()
      .getAllByRole("alert")
      .map((alert) => alert.textContent),
  ).toContain("Too many");
  fireEvent.click(failed().getByRole("button", { name: "Try again" }));
  await act(async () => fake.replyTo("projects.clone", result({ clone: running(2).id })));
  expect(source.getClones().dismissed).toEqual(new Set([refused().id]));
});

test("a failure in the dialog leads back to the address, also when newer clones pushed it out", async () => {
  const { fake } = await desktop();
  enter(url());
  await act(async () => started(fake));
  await refresh(fake, [{ ...running(), state: "cancelled", endedAt: 2 }]);
  expect(url().value.trim()).toBe(input.url);
  enter(url());
  const failure = { ...refused(20), message: "🐋".repeat(500) };
  await act(async () => fake.replyTo("projects.clone", result({ clone: failure.id })));
  await refresh(fake, [failure]);
  await refresh(fake, newerEndings);
  expect(form().getByText(failure.message)).toBeTruthy();
  fireEvent.click(button("Back"));
  expect(url().value.trim()).toBe(input.url);
});

test("only failures seen here are news, and the settings list the others until dismissed", async () => {
  const { fake } = await desktop();
  fireEvent.click(button("Close"));
  await refresh(fake, [refused()]);
  expect(screen.queryByRole("region", { name: /^Clone of/ })).toBeNull();
  await act(async () => openSettings("projects"));
  fireEvent.click(card().getByRole("button", { name: "Add existing folder…" }));
  expect(form().getByLabelText("Folder")).toBeTruthy();
  fireEvent.click(button("Close"));
  fireEvent.click(card().getByRole("button", { name: "Dismiss" }));
  expect(screen.queryByRole("region", { name: /^Clone of/ })).toBeNull();
});

test("subscription failure offers Retry and an older machine keeps Existing folder available", async () => {
  const { fake } = await desktop(false);
  expect(button("Clone").disabled).toBe(true);
  await act(async () =>
    fake.replyTo("clones.subscribe", { outcome: "error", code: "failed", message: "Try later" }),
  );
  fireEvent.click(button("Retry"));
  await act(async () =>
    fake.replyTo("clones.subscribe", { outcome: "error", code: "unknown_method", message: "Old" }),
  );
  expect(form().getByRole("alert").textContent).toContain("too old to clone");
  expect(button("Clone").disabled).toBe(true);
  shortcut("1");
  expect(form().getByRole("listbox")).toBeTruthy();
});

afterEach(() => {
  restoreRealTimers();
});

test("each job updates at most four times a second, with no repeated announcements and immediate endings", async () => {
  vi.useFakeTimers();
  const fake = fakeServer(connectedState(1));
  const source = createServerSource(fake.server);
  await vi.advanceTimersByTimeAsync(0);
  changed(fake, [running(), { ...running(2), name: "other" }]);
  render(
    <SourceProvider source={source}>
      <ProjectsPage />
    </SourceProvider>,
  );
  const rows = screen.getAllByRole("progressbar", { name: "Clone progress" });
  const regions = screen.getAllByRole("region", { name: /^Clone of/ });
  const statuses = regions.map((row) => within(row).getByRole("status"));
  expect(rows[0]?.hasAttribute("aria-valuenow")).toBe(false);
  expect(statuses[0]?.textContent).toBe("Connecting");
  const announced = vi.fn();
  const observer = new MutationObserver(announced);
  observer.observe(statuses[0]!, { subtree: true, childList: true, characterData: true });
  const phases = ["counting", "compressing", "receiving", "resolving", "checking-out"] as const;
  const labels = ["Preparing", "Preparing", "Downloading", "Unpacking", "Writing the files"];
  for (let i = 0; i < 5; i++) {
    const before = rows[0]?.getAttribute("aria-valuenow");
    for (let j = 0; j < 5; j++) {
      await refresh(fake, [
        { ...running(), phase: phases[i]!, percent: i * 20 + (j + 1) * 4, received: 2048 },
      ]);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(j === 4 ? 49 : 50);
      });
    }
    expect(rows[0]?.getAttribute("aria-valuenow")).toBe(before);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(rows[0]?.getAttribute("aria-valuenow")).toBe(String((i + 1) * 20));
    expect(statuses[0]?.textContent).toBe(labels[i]);
    expect(regions[0]?.textContent).toContain(`${(i + 1) * 20}% · 2 KiB`);
  }
  expect(announced).toHaveBeenCalledTimes(4);
  await refresh(fake, [done]);
  expect(screen.queryByRole("region", { name: /^Clone of/ })).toBeNull();
  observer.disconnect();
});

describe("across machines", () => {
  const local = localSummary();
  const forge = sshSummary(forgeId, "Forge", connectedState(1, "1", [], forgeId));
  const directory = { epoch: "e", seq: 1, reset: true, entities: [] };
  const dialog = () => within(screen.getByRole("dialog", { name: "Add project" }));
  const field = () => dialog().getByLabelText<HTMLInputElement>("Folder");
  const url = () => dialog().getByLabelText<HTMLInputElement>("Address of the repository");
  const type = (field: HTMLElement, value: string) =>
    fireEvent.change(field, { target: { value } });

  async function setup() {
    const machines = fakeMachines([local, forge]);
    const a = fakeServer(local.state, true);
    const b = fakeServer(forge.state, true);
    machines.part.server = (id) => (id === "local" ? a.server : b.server);
    const desktop = { machines: machines.part, server: a.server };
    const workspace = createWorkspace(desktop);
    const { user } = renderApp({ workspace, desktop });
    await waitFor(() => expect(b.waiting()).toContain("directory.subscribe"));
    await act(async () => {
      for (const fake of [a, b]) {
        expect(fake.waiting()).not.toContain("clones.subscribe");
        fake.subscribed(1, directory);
      }
    });
    await machinesConnected(workspace.source, 2);
    return { a, b, user, machines, workspace };
  }

  async function listed(fake: FakeServer, path = input.parent, connection = 1) {
    await act(async () =>
      fake.replyTo(
        "folders.list",
        result(
          {
            path,
            home: input.parent,
            parent: "/home",
            entries: [{ name: "repo", git: true, link: false, readable: true }],
            truncated: true,
          },
          connection,
        ),
      ),
    );
  }

  test("connecting an inactive machine keeps the typed folder and clone inputs on its saved route", async () => {
    const { machines, b } = await setup();
    act(() => machines.set([local, { ...forge, active: false }]));
    act(() => openAddProject("elsewhere", forgeId));
    type(field(), "/my-work");
    fireEvent.click(dialog().getByRole("tab", { name: "From GitHub" }));
    type(url(), input.url);
    fireEvent.click(dialog().getByRole("button", { name: /^Where/ }));
    type(dialog().getByLabelText("Folder name"), "my-copy");
    fireEvent.click(dialog().getByRole("button", { name: "Connect" }));
    expect(machines.mocks.connect).toHaveBeenCalledExactlyOnceWith(forgeId);
    act(() => machines.set([local, forge]));
    await waitFor(() => expect(b.waiting()).toContain("directory.subscribe"));
    await act(async () => b.subscribed(1, directory));
    await waitFor(() => expect(b.waiting()).toContain("folders.list"));
    await listed(b);
    expect(url().value).toBe(input.url);
    expect(dialog().getByLabelText<HTMLInputElement>("Folder name").value).toBe("my-copy");
    fireEvent.click(dialog().getByRole("tab", { name: "Existing folder" }));
    expect(field().value).toBe("/my-work");
    expect(dialog().getByRole("listbox", { name: "Folders in /home/u on Forge" })).toBeTruthy();
    fireEvent.click(dialog().getByRole("button", { name: "Add project" }));
    expect(b.requests.find((r) => r.method === "projects.add")?.params).toEqual({
      path: "/my-work",
    });
  });
});
