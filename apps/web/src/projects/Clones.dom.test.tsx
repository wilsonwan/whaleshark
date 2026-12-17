import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { draftFor, uploaded } from "../composer/drafts";
import { createWorkspace } from "../machines/workspace";
import { getMemory, newSessionKey, remember } from "../new-session/memory";
import { unknownClone, type Clone } from "../sessions/clones";
import { SourceProvider } from "../sessions/data";
import { createMockSource } from "../sessions/mock";
import { folder, link } from "../sessions/mock-folders";
import { createServerSource } from "../sessions/server-source";
import { ProjectsPage } from "../settings/ProjectsPage";
import { getOverlays, openAddProject, openSettings } from "../shell/overlays";
import { renderApp } from "../test/app";
import { changed, done, input, refused, running } from "../test/clones";
import { machinesConnected } from "../test/connections";
import { fakeMachines, forgeId, localSummary, sshSummary } from "../test/machines";
import { connectedState, fakeServer, result, type FakeServer } from "../test/server";
import { project } from "../test/sessions";

const form = () => within(screen.getByRole("dialog", { name: "Add project" }));
const url = () => form().getByLabelText<HTMLInputElement>("Repository URL");
const name = () => form().getByLabelText<HTMLInputElement>("Folder name");
const button = (name: string) => form().getByRole<HTMLButtonElement>("button", { name });
const browse = () => button("Browse for the folder to clone into");
const picker = () => within(screen.getByRole("dialog", { name: "Choose where to clone" }));
const choose = () => picker().getByRole<HTMLButtonElement>("button", { name: "Use this folder" });
const change = (element: HTMLElement, value: string) =>
  fireEvent.change(element, { target: { value } });
const enter = (element: HTMLElement) => fireEvent.keyDown(element, { key: "Enter" });
const shortcut = (key: string) =>
  fireEvent.keyDown(document.activeElement!, { key, ctrlKey: true });
const checkbox = () => form().getByRole("checkbox", { name: /Start a session after cloning/ });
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

test("keys and focus keep both tabs' values and submit original text with no silent truncation", async () => {
  const source = createMockSource({ projects: [], sessions: [] });
  const start = vi
    .spyOn(source, "startClone")
    .mockResolvedValue({ ok: false, failure: { message: "refused" } });
  renderApp({ source });
  await act(async () => openAddProject());
  const field = () => form().getByLabelText<HTMLInputElement>("Folder");
  expect(form().queryByLabelText("Repository URL")).toBeNull();
  change(field(), "/keep");
  shortcut("2");
  expect(document.activeElement).toBe(url());
  expect(checkbox().getAttribute("aria-checked")).toBe("false");
  change(url(), "https://user@host/repo.git");
  expect(document.getElementById(url().getAttribute("aria-describedby")!)?.textContent).toContain(
    "credentials",
  );
  expect(button("Clone").disabled).toBe(true);
  const long = "host:" + "x".repeat(2044);
  change(url(), long);
  expect(url().value).toBe(long);
  expect(form().getByRole("alert").textContent).toContain("2,048");
  change(url(), "ssh://git@host/team/one.git///");
  expect(name().value).toBe("one");
  change(name(), "🐋".repeat(64));
  expect(document.getElementById(name().getAttribute("aria-describedby")!)?.textContent).toContain(
    "255",
  );
  enter(name());
  expect(start).not.toHaveBeenCalled();
  const raw = " a\u202eb\u200b ";
  change(name(), raw);
  change(url(), "  host:other.git ");
  shortcut("1");
  expect(field().value).toBe("/keep");
  expect(document.activeElement).toBe(form().getByRole("listbox"));
  fireEvent.click(form().getByRole("tab", { name: "Clone by URL" }));
  expect(url().value).toBe("  host:other.git ");
  expect(name().value).toBe(raw);
  expect(document.querySelectorAll("[data-hidden-character]")).toHaveLength(2);
  await act(async () => enter(name()));
  expect(start).toHaveBeenCalledWith({ name: raw, url: "host:other.git", parent: "/home/user" });
  fireEvent.click(button("Cancel"));
  expect(getOverlays().addProject).toBeNull();
});

test("the picker follows a link to an existing project, handles root, and returns focus on Cancel", async () => {
  const source = createMockSource({
    projects: [project("p1", "added", "/added")],
    sessions: [],
    folders: { home: "/u", root: folder({ u: folder({ link: link("/added") }), added: folder() }) },
  });
  const before = source.getState();
  renderApp({ source });
  await act(async () => openAddProject());
  shortcut("2");
  change(url(), "host:repo");
  await act(async () => {
    fireEvent.click(browse());
  });
  const list = picker().getByRole("listbox");
  fireEvent.keyDown(list, { key: "ArrowDown" });
  await act(async () => enter(list));
  expect(picker().getByRole("listbox", { name: "Folders in /added on This server" })).toBeTruthy();
  await act(async () => {
    fireEvent.click(choose());
  });
  expect(form().getByText(/\/added\/repo/)).toBeTruthy();
  await act(async () => {
    fireEvent.click(browse());
  });
  await act(async () => {
    fireEvent.click(picker().getByRole("button", { name: "Up" }));
  });
  await act(async () => {
    fireEvent.click(picker().getByRole("button", { name: "Cancel" }));
  });
  expect(document.activeElement).toBe(browse());
  expect(form().getByText(/\/added\/repo/)).toBeTruthy();
  await act(async () => {
    fireEvent.click(browse());
  });
  await act(async () => {
    fireEvent.click(picker().getByRole("button", { name: "Up" }));
  });
  fireEvent.click(choose());
  expect(form().getByText("This server · /repo")).toBeTruthy();
  expect(source.getState()).toBe(before);
});

test("start refusals keep values and associate field and destination messages", async () => {
  const { fake } = await desktop();
  for (const code of ["invalid_url", "already_exists", "not_allowed", "failed"]) {
    fireEvent.click(button("Clone"));
    expect(url().disabled).toBe(true);
    shortcut("1");
    expect(name().disabled).toBe(true);
    const message =
      code === "not_allowed"
        ? "Choose a destination outside temporary clone folders."
        : "Refused " + code;
    await act(async () => fake.replyTo("projects.clone", { outcome: "error", code, message }));
    const alert = form().getByRole("alert");
    expect(alert.textContent).toBe(message);
    const field =
      code === "invalid_url"
        ? url()
        : code === "already_exists"
          ? name()
          : ["not_found", "not_a_folder", "permission_denied", "not_allowed"].includes(code)
            ? browse()
            : null;
    if (field) expect(field.getAttribute("aria-describedby")).toBe(alert.id);
    expect(url().value.trim()).toBe(input.url);
    expect(button("Clone").disabled).toBe(false);
  }
  enter(url());
  await act(async () => fake.replyTo("projects.clone", { outcome: "failure", reason: "timeout" }));
  expect(form().getByRole("alert").textContent).toBe(unknownClone);
  expect(fake.waiting()).not.toContain("projects.clone");
});

test("a directory arriving first opens New session without sending, keeping attachments", async () => {
  const { fake } = await desktop();
  const draft = draftFor(newSessionKey, "local");
  const chips = uploaded([{ id: "upload", name: "note", size: 1, kind: "file", mediaType: null }]);
  act(() => {
    remember({ project: "original", draft: "" });
    draft.update({ chips });
  });
  fireEvent.click(checkbox());
  enter(name());
  await act(async () => started(fake));
  await act(async () => reveal(fake));
  expect(getMemory().project).toBe("original");
  await refresh(fake, [done]);
  expect(getMemory().project).toBe("original");
  fireEvent.click(button("Change project"));
  expect(getMemory().project).toBe("p1");
  expect(getMemory().draft).toBe("");
  expect(draft.read().chips).toEqual(chips);
  expect(getOverlays().addProject).toBeNull();
  expect(fake.waiting()).not.toContain("sessions.start");
});

test("closing a known running clone leaves control with Projects even without any projects", async () => {
  const { fake } = await desktop();
  fireEvent.click(checkbox());
  enter(url());
  await act(async () => started(fake));
  await refresh(fake, [running()]);
  expect(button("Stop clone").disabled).toBe(false);
  fireEvent.click(button("Close"));
  expect(fake.waiting()).not.toContain("clones.cancel");
  await act(async () => openSettings("projects"));
  expect(screen.getByText("No projects")).toBeTruthy();
  const row = within(
    screen.getByRole("region", { name: /Clone into \/home\/u\/repo on This computer/ }),
  );
  expect(row.getByText("This computer · " + input.url)).toBeTruthy();
  const stop = row.getByRole<HTMLButtonElement>("button", { name: "Stop clone" });
  fireEvent.click(stop);
  expect(stop.disabled).toBe(true);
  await act(async () =>
    fake.replyTo("clones.cancel", { outcome: "error", code: "failed", message: "Stop failed" }),
  );
  expect(row.getByRole("alert").textContent).toBe("Stop failed");
  fireEvent.click(stop);
  await refresh(fake, [done]);
  await act(async () => {
    fake.replyTo("clones.cancel", result({}));
    reveal(fake);
  });
  expect(getOverlays().settings).toBe("projects");
  expect(getMemory().project).toBeNull();
  expect(row.getByRole("status").textContent).toContain("Done");
  fireEvent.click(row.getByRole("button", { name: "Dismiss" }));
  await refresh(fake, [done]);
  expect(screen.queryByRole("region", { name: /Clone into/ })).toBeNull();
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
  expect(form().getByRole("alert").textContent).toContain("Update");
  expect(button("Clone").disabled).toBe(true);
  shortcut("1");
  expect(form().getByRole("listbox")).toBeTruthy();
});

test("a cancelled job unlocks edits and failures keep the whole message and require a manual add", async () => {
  const { fake } = await desktop();
  enter(url());
  await act(async () => started(fake));
  await refresh(fake, [running()]);
  fireEvent.click(button("Stop clone"));
  await act(async () => fake.replyTo("clones.cancel", result({})));
  expect(name().disabled).toBe(true);
  await refresh(fake, [{ ...running(), state: "cancelled", endedAt: 2 }]);
  expect(form().getByText(/The clone was stopped/)).toBeTruthy();
  expect(name().disabled).toBe(false);
  enter(name());
  const failure = { ...refused(2), message: "🐋".repeat(500) };
  await act(async () => fake.replyTo("projects.clone", result({ clone: failure.id })));
  await refresh(fake, [failure]);
  expect(form().getByText(failure.message)).toBeTruthy();
  await refresh(fake, newerEndings);
  expect(form().getByText(failure.message)).toBeTruthy();
  expect(name().disabled).toBe(false);
  fireEvent.click(button("Add existing folder…"));
  expect(form().getByLabelText<HTMLInputElement>("Folder").value).toBe("");
  expect(fake.waiting()).not.toContain("projects.add");
});

test("failures show the server's location advice, with review and manual recovery in Projects", async () => {
  const { fake } = await desktop();
  act(() => openSettings("projects"));
  const messages = [
    "The complete clone remains in the requested folder.",
    "The complete clone is now at /other.",
    "The location could not be confirmed.",
  ];
  const codes: Extract<Clone, { state: "failed" }>["code"][] = [
    "already_exists",
    "no_space",
    "authentication_failed",
  ];
  for (const [i, code] of codes.entries()) {
    const message = messages[i % 3]!;
    await refresh(fake, [{ ...refused(i + 1), parent: "/chosen", code, message }]);
    expect(screen.getByText(message)).toBeTruthy();
  }
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(url().value).toBe(input.url);
  expect(name().value).toBe(input.name);
  expect(form().getByText("This computer · /chosen/repo")).toBeTruthy();
  await act(async () => fake.replyTo("folders.list", result(folderListing)));
  expect(form().getByText("This computer · /chosen/repo")).toBeTruthy();
  expect(fake.waiting()).not.toContain("projects.clone");
  fireEvent.click(button("Cancel"));
  fireEvent.click(screen.getByRole("button", { name: "Add existing folder…" }));
  const field = form().getByLabelText<HTMLInputElement>("Folder");
  change(field, "/verified");
  fireEvent.click(button("Add project"));
  expect(fake.requests.find((r) => r.method === "projects.add")?.params).toEqual({
    path: "/verified",
  });
});

afterEach(() => {
  vi.useRealTimers();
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
  const statuses = screen
    .getAllByRole("region", { name: /Clone into/ })
    .map((row) => within(row).getByRole("status"));
  expect(rows[0]?.hasAttribute("value")).toBe(false);
  expect(statuses[0]?.getAttribute("aria-live")).toBe("polite");
  expect(statuses[0]?.textContent).toContain("Connecting");
  const counts = [0, 0];
  const observers = statuses.map((node, i) => {
    const observer = new MutationObserver(() => {
      counts[i]++;
    });
    observer.observe(node, { subtree: true, childList: true, characterData: true });
    return observer;
  });
  const phases = ["counting", "compressing", "receiving", "resolving", "checking-out"] as const;
  const labels = [
    "Counting objects",
    "Compressing objects",
    "Receiving objects",
    "Resolving deltas",
    "Checking out files",
  ];
  for (let i = 0; i < 5; i++) {
    for (let j = 0; j < 5; j++) {
      await refresh(fake, [
        { ...running(), phase: phases[i]!, percent: i * 20 + (j + 1) * 4, received: 0 },
        { ...running(2), name: "other", percent: i === 0 ? 0 : i === 4 ? 60 : i * 20 - 4 + j },
      ]);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(j === 4 ? 49 : 50);
      });
    }
    expect(counts[0]).toBe(i);
    expect(counts[1]).toBe(i);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(rows[1]?.getAttribute("value")).toBe(String(Math.min(i, 3) * 20));
    expect(statuses[0]?.textContent).toContain(labels[i]);
    expect(rows[0]?.getAttribute("value")).toBe(String((i + 1) * 20));
    expect(statuses[0]?.textContent).toContain("0 bytes");
    expect(counts[0]).toBe(i + 1);
    expect(counts[1]).toBe(Math.min(i + 1, 4));
  }
  await refresh(fake, [{ ...done, phase: "receiving", received: 23 }]);
  expect(statuses[0]?.textContent).toContain("Done · Receiving objects · 23 bytes");
  for (const observer of observers) observer.disconnect();
});

test("the draft question survives history eviction and Keep preserves the original project", async () => {
  const { fake } = await desktop();
  act(() => remember({ project: "original", draft: "mine" }));
  fireEvent.click(checkbox());
  enter(name());
  await act(async () => started(fake));
  await act(async () => reveal(fake));
  await refresh(fake, [done]);
  expect(button("Change project")).toBeTruthy();
  await refresh(fake, newerEndings);
  fireEvent.click(button("Keep current project"));
  expect(getMemory()).toMatchObject({ project: "original", draft: "mine" });
  expect(getOverlays().settings).toBe("projects");
  expect(getOverlays().addProject).toBeNull();
  expect(fake.waiting()).not.toContain("sessions.start");
});

describe("across machines", () => {
  const local = localSummary();
  const forge = sshSummary(forgeId, "Forge", connectedState(1, "1", [], forgeId));
  const directory = { epoch: "e", seq: 1, reset: true, entities: [] };
  const dialog = () => within(screen.getByRole("dialog", { name: "Add project" }));
  const field = () => dialog().getByLabelText<HTMLInputElement>("Folder");
  const url = () => dialog().getByLabelText<HTMLInputElement>("Repository URL");
  const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
  const machine = () => screen.getByRole("combobox", { name: "Connection" });
  const type = (field: HTMLElement, value: string) =>
    fireEvent.change(field, { target: { value } });
  const enter = (field: HTMLElement) => fireEvent.keyDown(field, { key: "Enter" });
  type User = ReturnType<typeof renderApp>["user"];

  async function select(user: User, name: RegExp) {
    await user.click(machine());
    await user.click(await screen.findByRole("option", { name }));
  }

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

  test("a late listing cannot cross a switch back or a new opening, and an add beside the filter shows its project", async () => {
    const { a, b, machines, user } = await setup();
    act(() => openAddProject());
    await select(user, /^Forge/);
    await select(user, /^This computer/);
    await listed(a, "/abandoned");
    expect(dialog().queryByText(/abandoned/)).toBeNull();
    await listed(a);
    expect(dialog().getByText(/Not every folder/)).toBeTruthy();
    fireEvent.click(button("Cancel"));
    act(() => machines.set([local, { ...forge, selection: 1 }]));
    act(() => openAddProject());
    expect(machine().textContent).toContain("Forge");
    await listed(b, "/old");
    expect(dialog().queryByText(/old$/)).toBeNull();
    await listed(b);
    type(field(), "/same");
    enter(field());
    expect(b.requests.find((r) => r.method === "folders.list")?.params).toEqual({
      path: "/same",
      hidden: false,
    });
    await listed(b, "/same");
    fireEvent.click(button("Up"));
    expect(b.requests.find((r) => r.method === "folders.list")?.params).toEqual({
      path: "/home",
      hidden: false,
    });
    await listed(b, "/home");
    fireEvent.click(dialog().getByRole("switch", { name: "Show hidden" }));
    expect(b.requests.find((r) => r.method === "folders.list")?.params).toEqual({
      path: "/home",
      hidden: true,
    });
    await listed(b, "/home");
    fireEvent.click(button("Home"));
    expect(b.requests.find((r) => r.method === "folders.list")?.params).toEqual({ hidden: true });
    await listed(b);
    act(() => machines.set([{ ...local, selection: 1 }, forge]));
    fireEvent.click(dialog().getByRole("option", { name: /repo/ }));
    fireEvent.click(dialog().getByRole("button", { name: "Add project" }));
    expect(machine().hasAttribute("data-disabled")).toBe(true);
    expect(b.requests.find((r) => r.method === "projects.add")?.params).toEqual({
      path: "/home/u/repo",
    });
    expect(a.waiting()).not.toContain("projects.add");
    await act(async () =>
      b.replyTo(
        "projects.add",
        result({ project: { id: "p1", name: "repo", path: "/home/u/repo" } }),
      ),
    );
    expect(getOverlays().reveal).toBe(forgeId + "/p1");
    expect(machines.mocks.choose).not.toHaveBeenCalled();
    act(() => {
      for (const fake of [a, b])
        fake.changed(1, "e", 1, 2, [
          { kind: "project", id: "p1", seq: 2, data: { name: "repo", path: "/home/u/repo" } },
        ]);
    });
    await waitFor(() => expect(getOverlays().reveal).toBeNull());
    expect(
      Array.from(document.querySelectorAll("[data-project-id]"), (row) =>
        row.getAttribute("data-project-id"),
      ),
    ).toEqual(["local/p1", forgeId + "/p1"]);
  });

  test("connecting an inactive machine keeps the typed folder and clone inputs on its saved route", async () => {
    const { machines, b } = await setup();
    act(() => machines.set([local, { ...forge, active: false }]));
    act(() => openAddProject("elsewhere", forgeId));
    type(field(), "/my-work");
    fireEvent.click(dialog().getByRole("tab", { name: "Clone by URL" }));
    type(url(), input.url);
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
