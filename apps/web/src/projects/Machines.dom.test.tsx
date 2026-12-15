import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { draftFor } from "../composer/drafts";
import { createWorkspace, type Workspace } from "../machines/workspace";
import { getMemory } from "../new-session/memory";
import { ready } from "../sessions/merged-source";
import { closeSettings, getOverlays, openAddProject, openSettings } from "../shell/overlays";
import { renderApp } from "../test/app";
import { changed, done, input, refused, running } from "../test/clones";
import { fakeMachines, forgeId, localSummary, sshSummary } from "../test/machines";
import { connectedState, fakeServer, result, type FakeServer } from "../test/server";

const local = localSummary();
const forge = sshSummary(forgeId, "Forge", connectedState(1, "1", [], forgeId));
const directory = { epoch: "e", seq: 1, reset: true, entities: [] };
const dialog = () => within(screen.getByRole("dialog", { name: "Add project" }));
const field = () => dialog().getByLabelText<HTMLInputElement>("Folder");
const url = () => dialog().getByLabelText<HTMLInputElement>("Repository URL");
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const machine = () => screen.getByRole("combobox", { name: "Connection" });
const type = (field: HTMLElement, value: string) => fireEvent.change(field, { target: { value } });
const enter = (field: HTMLElement) => fireEvent.keyDown(field, { key: "Enter" });
type User = ReturnType<typeof renderApp>["user"];

async function choices() {
  const search = await screen.findByRole("combobox", { name: "Search options" });
  return within(search.closest<HTMLElement>(".floating-layer")!).getAllByRole("option");
}

async function select(user: User, name: RegExp) {
  await user.click(machine());
  await user.click(await screen.findByRole("option", { name }));
}

const connected = (workspace: Workspace, count: number) =>
  waitFor(() =>
    expect(workspace.source.getState()?.machines.filter((m) => ready(m.connection))).toHaveLength(
      count,
    ),
  );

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
  await connected(workspace, 2);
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

test("the sample folder trees, tab and parent picker follow the explicit machine, including a switch back", async () => {
  const workspace = createWorkspace({});
  const { user } = renderApp({ workspace });
  await connected(workspace, 2);
  await user.click(button("Add project"));
  await waitFor(() => expect(document.activeElement).toBe(machine()));
  expect(machine().textContent).toContain("workstation");
  expect(dialog().getByRole("option", { name: "workstation" })).toBeTruthy();
  await user.keyboard("{ArrowDown}");
  const options = await choices();
  expect(options.map((o) => [o.textContent, o.title])).toEqual([
    ["workstation", "Connected"],
    ["build-linux", "Connected"],
    ["vps-eu", "Reconnecting"],
  ]);
  await user.click(options[1]!);
  await dialog().findByRole("listbox", { name: "Folders in /home/dev on build-linux" });
  expect(dialog().getByRole("option", { name: "build-linux" })).toBeTruthy();
  fireEvent.click(dialog().getByRole("option", { name: "code" }));
  expect(field().value).toBe("/home/dev/code");
  fireEvent.keyDown(document, { key: "2", ctrlKey: true });
  type(url(), "host:demo");
  type(dialog().getByLabelText("Folder name"), "test");
  fireEvent.click(button("Browse for the folder to clone into"));
  const picker = within(screen.getByRole("dialog", { name: "Choose where to clone" }));
  await picker.findByRole("listbox", { name: "Folders in /home/dev on build-linux" });
  fireEvent.doubleClick(picker.getByRole("option", { name: "code" }));
  await picker.findByRole("listbox", { name: "Folders in /home/dev/code on build-linux" });
  fireEvent.click(picker.getByRole("button", { name: "Use this folder" }));
  await select(user, /^workstation/);
  expect(url().value).toBe("");
  expect(dialog().getByLabelText<HTMLInputElement>("Folder name").value).toBe("");
  expect(dialog().getByText("/home/dev")).toBeTruthy();
  await select(user, /^build-linux/);
  fireEvent.keyDown(document, { key: "1", ctrlKey: true });
  expect(field().value).toBe("");
  expect(dialog().queryByRole("option", { selected: true })).toBeNull();
});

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

test("the full list includes inactive machines without prompting and the chosen target waits for a live directory", async () => {
  const { user, machines, b } = await setup();
  const extra = Array.from({ length: 31 }, (_, i) =>
    sshSummary(
      i.toString(16).padStart(12, "0"),
      i === 30 ? "🐋".repeat(64) : "Host " + i,
      undefined,
      { active: false },
    ),
  );
  act(() => machines.set([local, forge, ...extra]));
  act(() => openAddProject());
  await user.click(machine());
  const options = await choices();
  expect(options).toHaveLength(33);
  expect(options.at(-1)?.textContent).toBe("🐋".repeat(64));
  expect(options.at(-1)?.title).toBe("Not connected");
  await user.click(options.at(-1)!);
  expect(machines.mocks.connect).not.toHaveBeenCalled();
  expect(machines.mocks.retry).not.toHaveBeenCalled();
  fireEvent.click(dialog().getByRole("button", { name: "Connect" }));
  expect(machines.mocks.connect).toHaveBeenCalledExactlyOnceWith(extra.at(-1)!.id);
  act(() => machines.set([local, forge]));
  expect(machine().textContent).toContain("This computer");
  fireEvent.click(button("Cancel"));
  await select(user, /^Forge/);
  expect(screen.getByText("Add a project on Forge to start a session")).toBeTruthy();
  fireEvent.click(within(screen.getByRole("main")).getByRole("button", { name: "Add project" }));
  await listed(b);
  type(field(), "/keep");
  act(() =>
    b.setState({ ...forge.state, state: "unavailable", connectedBefore: true, message: "Offline" }),
  );
  await dialog().findByText("Forge · Reconnecting. Results may be out of date.");
  expect(dialog().getByRole<HTMLButtonElement>("button", { name: "Add project" }).disabled).toBe(
    true,
  );
  expect(button("Home").disabled).toBe(true);
  fireEvent.click(dialog().getByRole("button", { name: "Try again" }));
  expect(machines.mocks.retry).toHaveBeenCalledExactlyOnceWith(forgeId);
  act(() => b.setState(connectedState(2, "1", [], forgeId)));
  await dialog().findByText("Forge · Syncing. Results may be out of date.");
  expect(b.waiting()).not.toContain("folders.list");
  act(() => b.subscribed(2, directory));
  await waitFor(() => expect(b.waiting()).toContain("folders.list"));
  await listed(b, "/refreshed", 2);
  act(() => machines.set([local, { ...forge, name: "Renamed" }]));
  expect(field().value).toBe("/keep");
  expect(dialog().getByRole("listbox", { name: "Folders in /refreshed on Renamed" })).toBeTruthy();
  act(() => machines.set([local]));
  expect(machine().textContent).toContain("This computer");
  expect(field().value).toBe("");
  expect(b.waiting()).not.toContain("projects.add");
});

const clone = (machineName: string) =>
  within(screen.getByRole("region", { name: "Clone into /home/u/repo on " + machineName }));

test("equal clone ids keep independent snapshots, stops, failures, retries and dismissals whatever the filter", async () => {
  const { a, b, machines, workspace } = await setup();
  await act(async () => {
    for (const fake of [a, b]) fake.replyTo("clones.subscribe", result({ clones: [running()] }));
    openSettings("projects");
  });
  expect(screen.getAllByRole("button", { name: /^Add project/ })).toEqual([button("Add project…")]);
  fireEvent.click(clone("Forge").getByRole("button", { name: "Stop clone" }));
  expect(b.requests.find((r) => r.method === "clones.cancel")?.params).toEqual({
    clone: running().id,
  });
  expect(a.waiting()).not.toContain("clones.cancel");
  act(() => machines.set([{ ...local, selection: 1 }, forge]));
  expect(clone("Forge")).toBeTruthy();
  expect(clone("This computer")).toBeTruthy();
  const suffix = "/" + "🐋".repeat(199);
  await act(async () => {
    b.replyTo("clones.cancel", result({}));
    changed(b, [refused()]);
    changed(a, [{ ...done, project: suffix }]);
    machines.set([local, forge]);
  });
  expect(workspace.source.forMachine!("local").getClones().clones[0]?.project).toBe(
    "local/" + suffix,
  );
  expect(clone("This computer").getByText(/Done/)).toBeTruthy();
  fireEvent.click(clone("This computer").getByRole("button", { name: "Dismiss" }));
  expect(clone("Forge").getByText(/Git could not finish/)).toBeTruthy();
  fireEvent.click(clone("Forge").getByRole("button", { name: "Try again" }));
  expect(machine().textContent).toContain("Forge");
  expect(url().value).toBe(input.url);
  expect(b.waiting()).not.toContain("projects.clone");
  fireEvent.click(button("Cancel"));
  fireEvent.click(clone("Forge").getByRole("button", { name: "Add existing folder…" }));
  expect(machine().textContent).toContain("Forge");
  expect(field().value).toBe("");
  expect(b.waiting()).not.toContain("projects.add");
  fireEvent.click(button("Cancel"));
  act(() => changed(b, [{ ...done, project: suffix }]));
  const job = workspace.source.forMachine!(forgeId).getClones().clones[0]!;
  expect(job.project).toBe(forgeId + "/" + suffix);
  expect(Array.from(job.project!).length).toBe(213);
  expect(clone("Forge").getByText(/Done/)).toBeTruthy();
  expect(screen.queryByRole("region", { name: /Clone into .*This computer/ })).toBeNull();
  act(() => machines.set([local, { ...forge, route: 2 }]));
  expect(screen.queryByRole("region", { name: /Clone into .*Forge/ })).toBeNull();
});

test("a dropped source keeps stale clones until a fresh snapshot and an older server affects only its own jobs", async () => {
  const { a, b } = await setup();
  await act(async () => {
    a.replyTo("clones.subscribe", result({ clones: [running()] }));
    b.replyTo("clones.subscribe", result({ clones: [running()] }));
    openSettings("projects");
  });
  act(() => b.setState({ ...forge.state, state: "connecting" }));
  const stop = (name: string) =>
    clone(name).getByRole<HTMLButtonElement>("button", { name: "Stop clone" });
  expect(stop("Forge").disabled).toBe(true);
  expect(stop("This computer").disabled).toBe(false);
  await act(async () => {
    b.setState(connectedState(2, "1", [], forgeId));
    b.subscribed(2, directory);
  });
  expect(stop("Forge").disabled).toBe(true);
  await act(async () =>
    b.replyTo("clones.subscribe", { outcome: "error", code: "unknown_method", message: "Old" }),
  );
  expect(screen.getByText(/Update the server on .* to use cloning/)).toBeTruthy();
  expect(stop("Forge").disabled).toBe(true);
  expect(stop("This computer").disabled).toBe(false);
  await act(async () => {
    b.setState(connectedState(3, "1", [], forgeId));
    b.subscribed(3, directory);
  });
  await act(async () => b.replyTo("clones.subscribe", result({ clones: [] }, 3)));
  expect(screen.queryByRole("region", { name: /Clone into .*Forge/ })).toBeNull();
  expect(stop("This computer").disabled).toBe(false);
});

test.each(["directory", "clone"])(
  "only the followed machine can open New session with an occupied draft when %s arrives first",
  async (first) => {
    const { a, b, machines, user, workspace } = await setup();
    const start = vi.spyOn(workspace.source.forMachine!(forgeId), "startSession");
    await act(async () => {
      for (const fake of [a, b]) fake.replyTo("clones.subscribe", result({ clones: [] }));
      draftFor("", forgeId).update({ text: "Forge draft" });
      draftFor("", "local").update({ text: "Local draft" });
      openSettings("projects");
    });
    fireEvent.click(button("Add project…"));
    expect(machine().textContent).toContain("This computer");
    await select(user, /^Forge/);
    await listed(b);
    fireEvent.click(dialog().getByRole("tab", { name: "Clone by URL" }));
    type(url(), input.url);
    fireEvent.click(dialog().getByRole("checkbox", { name: /Start a session/ }));
    enter(url());
    expect(machine().hasAttribute("data-disabled")).toBe(true);
    expect(b.requests.find((r) => r.method === "projects.clone")?.params).toEqual(input);
    expect(a.waiting()).not.toContain("projects.clone");
    await act(async () => b.replyTo("projects.clone", result({ clone: done.id })));
    const project = (fake: FakeServer) =>
      fake.changed(1, "e", 1, 2, [
        { kind: "project", id: done.project, seq: 2, data: { name: "repo", path: "/home/u/repo" } },
      ]);
    act(() => {
      machines.set([{ ...local, selection: 1 }, forge]);
      changed(a, [done]);
      project(a);
      if (first === "directory") project(b);
      else changed(b, [done]);
    });
    await waitFor(() =>
      expect(workspace.source.getState()?.projects.length).toBe(first === "directory" ? 2 : 1),
    );
    expect(dialog().queryByText("Change project")).toBeNull();
    expect(machine().hasAttribute("data-disabled")).toBe(true);
    act(() => (first === "directory" ? changed(b, [done]) : project(b)));
    fireEvent.click(await screen.findByRole("button", { name: "Change project" }));
    expect(getMemory().project).toBe(forgeId + "/p1");
    expect(machine().textContent).toContain("Forge");
    expect(screen.getByRole("combobox", { name: "Project" }).textContent).toContain("repo");
    expect(screen.getByDisplayValue("Forge draft")).toBeTruthy();
    expect(draftFor("", "local").read().text).toBe("Local draft");
    expect(start).not.toHaveBeenCalled();
  },
);

test("an incompatible server offers update advice, never a listing or an automatic retry", async () => {
  const { b, machines } = await setup();
  act(() => {
    b.setState({
      state: "incompatible",
      machine: forgeId,
      socket: forge.state.socket,
      server: { name: "Other", version: "1" },
      appProtocol: 1,
      serverProtocol: 2,
    });
    openAddProject("elsewhere", forgeId);
  });
  await dialog().findByText("Update this app");
  expect(button("Home").disabled).toBe(true);
  expect(machines.mocks.retry).not.toHaveBeenCalled();
  expect(machines.mocks.connect).not.toHaveBeenCalled();
  expect(b.waiting()).not.toContain("folders.list");
  await act(async () => {
    b.setState(connectedState(2, "1", [], forgeId));
    b.replyTo("directory.subscribe", { outcome: "error", code: "unknown_method", message: "Old" });
  });
  await dialog().findByText(/too old for this app/);
  expect(b.waiting()).not.toContain("folders.list");
  fireEvent.click(button("Cancel"));
  expect(getOverlays().addProject).toBeNull();
});

test("the same route id cannot carry a pending Add to its replacement", async () => {
  const { b, machines } = await setup();
  act(() => openAddProject("elsewhere", forgeId));
  await listed(b);
  type(field(), "/old");
  fireEvent.click(dialog().getByRole("button", { name: "Add project" }));
  expect(machine().hasAttribute("data-disabled")).toBe(true);
  await act(async () => {
    machines.set([local, { ...forge, route: 9 }]);
    b.replyTo("projects.add", result({ project: { id: "p1", name: "old", path: "/old" } }));
  });
  expect(field().value).toBe("");
  expect(getOverlays().reveal).toBeNull();
  expect(b.waiting()).not.toContain("projects.add");
  expect(machine().hasAttribute("data-disabled")).toBe(false);
});

test("a typed folder is checked by code point before the request on the chosen server", async () => {
  const { a, b } = await setup();
  act(() => openAddProject("elsewhere", forgeId));
  await listed(b);
  const path = "/" + "🐋".repeat(4095);
  type(field(), path + "x");
  await act(async () => {
    enter(field());
  });
  expect(b.waiting()).not.toContain("folders.list");
  type(field(), path);
  enter(field());
  expect(b.requests.find((r) => r.method === "folders.list")?.params).toEqual({
    path,
    hidden: false,
  });
  expect(a.waiting()).not.toContain("folders.list");
});

test("Try again makes the third sample tree available without losing the path or adding it", async () => {
  const workspace = createWorkspace({});
  const { user } = renderApp({ workspace });
  await connected(workspace, 2);
  act(() => openAddProject());
  await select(user, /^vps-eu/);
  type(field(), "/home/dev/vps-eu");
  expect(dialog().getByRole<HTMLButtonElement>("button", { name: "Add project" }).disabled).toBe(
    true,
  );
  fireEvent.click(button("Try again"));
  await dialog().findByRole("listbox", { name: "Folders in /home/dev on vps-eu" });
  expect(dialog().getByRole("option", { name: "vps-eu" })).toBeTruthy();
  expect(field().value).toBe("/home/dev/vps-eu");
  expect(dialog().getByRole<HTMLButtonElement>("button", { name: "Add project" }).disabled).toBe(
    false,
  );
});

test.each(["clone", "directory"])(
  "a draft without a project waits for a choice when %s arrives first",
  async (first) => {
    const { a, workspace } = await setup();
    const draft = screen.getByRole("textbox", { name: "Message" });
    type(draft, "keep my draft");
    await act(async () => a.replyTo("clones.subscribe", result({ clones: [] })));
    fireEvent.click(within(screen.getByRole("main")).getByRole("button", { name: "Add project" }));
    await listed(a);
    fireEvent.click(dialog().getByRole("tab", { name: "Clone by URL" }));
    type(url(), input.url);
    fireEvent.click(dialog().getByRole("checkbox", { name: /Start a session/ }));
    enter(url());
    await act(async () => a.replyTo("projects.clone", result({ clone: done.id })));
    const project = () =>
      a.changed(1, "e", 1, 2, [
        { kind: "project", id: done.project, seq: 2, data: { name: "repo", path: "/home/u/repo" } },
      ]);
    if (first === "directory") {
      act(project);
      await waitFor(() => expect(workspace.source.getState()?.projects).toHaveLength(1));
      act(() => changed(a, [done]));
    } else {
      act(() => changed(a, [done]));
      expect(dialog().queryByText("Change project")).toBeNull();
      act(project);
    }
    const change = await screen.findByRole("button", { name: "Change project" });
    expect(getMemory().project).toBeNull();
    if (first === "directory") {
      fireEvent.click(button("Keep current project"));
      act(closeSettings);
      expect(getMemory().project).toBeNull();
      expect(screen.getByRole("combobox", { name: "Project" }).textContent).toBe(
        "Choose a project",
      );
      expect(button("Send").disabled).toBe(true);
    } else {
      fireEvent.click(change);
      expect(getMemory().project).toBe("local/" + done.project);
    }
    expect(screen.getByDisplayValue("keep my draft")).toBeTruthy();
    expect(a.waiting()).not.toContain("sessions.start");
  },
);

test("Try again opens Add project focused on Machine with the failed clone ready to review", async () => {
  const { b, user } = await setup();
  await act(async () => {
    b.replyTo("clones.subscribe", result({ clones: [refused()] }));
    openSettings("projects");
  });
  await user.click(clone("Forge").getByRole("button", { name: "Try again" }));
  expect(url().value).toBe(input.url);
  await waitFor(() => expect(document.activeElement).toBe(machine()));
  await user.keyboard("{ArrowDown}");
  expect(await screen.findByRole("option", { name: /^This computer/ })).toBeTruthy();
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
  expect(b.requests.find((r) => r.method === "projects.add")?.params).toEqual({ path: "/my-work" });
});

test("a directory resynchronisation on the same connection keeps one clone subscription", async () => {
  const { b, workspace } = await setup();
  const source = workspace.source.forMachine!(forgeId);
  await act(async () => b.replyTo("clones.subscribe", result({ clones: [running()] })));
  act(() => b.changed(1, "e", 3, 4));
  expect(b.waiting()).toContain("directory.subscribe");
  await act(async () => b.subscribed(1, { ...directory, seq: 4 }));
  expect(b.waiting()).not.toContain("clones.subscribe");
  expect(source.getClones().current).toBe(true);
  expect(source.getClones().clones).toEqual([running()]);
});
