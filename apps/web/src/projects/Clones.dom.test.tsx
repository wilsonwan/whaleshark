import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { beginClone, finishClone } from "./followed-clones";
import { draftFor, uploaded } from "../composer";
import { createWorkspace } from "../machines/workspace";
import { getMemory, memoryFor, newSessionKey, remember } from "../new-session";
import { unknownClone, type Clone, SourceProvider } from "../sessions";
import { createServerSource } from "../sessions/server-source";
import { ProjectsPage } from "../settings/ProjectsPage";
import { getOverlays, openAddProject, openSettings } from "../shell/overlays";
import { currentView, getHistory, renderApp, toggleSidebar } from "../test/app";
import { changed, done, input, refused, running } from "../test/clones";
import { machinesConnected } from "../test/connections";
import { fakeMachines, forgeId, localSummary, sshSummary } from "../test/machines";
import { connectedState, fakeServer, result, type FakeServer } from "../test/server";
import { restoreRealTimers } from "../test/timers";

const form = () => within(screen.getByRole("dialog", { name: "Add folder" }));
const field = () => form().getByLabelText<HTMLInputElement>("A folder, or owner/name on GitHub");
const button = (name: string) => form().getByRole<HTMLButtonElement>("button", { name });
const cloneRow = () => form().getByRole<HTMLButtonElement>("button", { name: /^Clone / });
const change = (element: HTMLElement, value: string) =>
  fireEvent.change(element, { target: { value } });
const enter = (element: HTMLElement) => fireEvent.keyDown(element, { key: "Enter" });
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
  change(field(), " " + input.url + " ");
  return { fake, source };
}

/** An older server does not choose the folder, so the app asks where home is. */
async function press(fake: FakeServer) {
  await act(async () => enter(field()));
  if (fake.waiting().includes("folders.list"))
    await act(async () => fake.replyTo("folders.list", result(folderListing)));
}

test("an older server gets the folder and the name with the address, and a refusal is said at the field", async () => {
  const { fake } = await desktop();
  expect(fake.waiting()).not.toContain("forge.repositories");
  await press(fake);
  expect(fake.requests.findLast((r) => r.method === "projects.clone")?.params).toEqual(input);
  await act(async () =>
    fake.replyTo("projects.clone", { outcome: "error", code: "failed", message: "Refused" }),
  );
  const alert = form().getByRole("alert");
  expect(alert.textContent).toBe("Refused");
  expect(field().getAttribute("aria-describedby")).toBe(alert.id);
  expect(field().value.trim()).toBe(input.url);
  await press(fake);
  await act(async () => fake.replyTo("projects.clone", { outcome: "failure", reason: "timeout" }));
  expect(form().getByRole("alert").textContent).toBe(unknownClone);
});

test("an address with a login in it is refused and never sent", async () => {
  const { fake } = await desktop();
  change(field(), "https://user@host/repo.git");
  expect(form().getByRole("alert").textContent).toContain("credential helper");
  expect(form().queryByRole("button", { name: /^Clone / })).toBeNull();
  await act(async () => enter(field()));
  expect(fake.requests.some((r) => r.method === "projects.clone")).toBe(false);
});

test("a finished clone closes the dialog and is chosen in New session, with its draft kept", async () => {
  const { fake } = await desktop();
  const draft = draftFor(newSessionKey, "local");
  const chips = uploaded([{ id: "upload", name: "note", size: 1, kind: "file", mediaType: null }]);
  act(() => {
    remember({ project: "original", draft: "" });
    draft.update({ chips });
  });
  await press(fake);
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
  await press(fake);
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
  await press(fake);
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
  await press(fake);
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
  await press(fake);
  await act(async () => started(fake));
  await refresh(fake, [{ ...running(), state: "cancelled", endedAt: 2 }]);
  expect(field().value.trim()).toBe(input.url);
  await press(fake);
  const failure = { ...refused(20), message: "🐋".repeat(500) };
  await act(async () => fake.replyTo("projects.clone", result({ clone: failure.id })));
  await refresh(fake, [failure]);
  await refresh(fake, newerEndings);
  expect(form().getByText(failure.message)).toBeTruthy();
  fireEvent.click(button("Back"));
  expect(field().value.trim()).toBe(input.url);
});

test("only failures seen here are news, and the settings list the others until dismissed", async () => {
  const { fake } = await desktop();
  fireEvent.click(button("Close"));
  await refresh(fake, [refused()]);
  expect(screen.queryByRole("region", { name: /^Clone of/ })).toBeNull();
  await act(async () => openSettings("projects"));
  fireEvent.click(card().getByRole("button", { name: "Add existing folder…" }));
  expect(field()).toBeTruthy();
  fireEvent.click(button("Close"));
  fireEvent.click(card().getByRole("button", { name: "Dismiss" }));
  expect(screen.queryByRole("region", { name: /^Clone of/ })).toBeNull();
});

test("subscription failure offers Retry and an older machine keeps the folders available", async () => {
  const { fake } = await desktop(false);
  expect(cloneRow().disabled).toBe(true);
  await act(async () =>
    fake.replyTo("clones.subscribe", { outcome: "error", code: "failed", message: "Try later" }),
  );
  fireEvent.click(button("Retry"));
  await act(async () =>
    fake.replyTo("clones.subscribe", { outcome: "error", code: "unknown_method", message: "Old" }),
  );
  expect(form().getByText(/too old to clone/)).toBeTruthy();
  expect(cloneRow().disabled).toBe(true);
  expect(button("Look elsewhere on This computer").disabled).toBe(false);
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

  test("a background clone leaves a draft on another computer in its folder", async () => {
    const { workspace } = await setup();
    const source = workspace.source.forMachine!(forgeId);
    vi.spyOn(source, "startClone").mockResolvedValue({ ok: true, value: done.id });
    const original = forgeId + "/original";
    const draft = draftFor(newSessionKey, forgeId);
    draft.belongsTo(original);
    draft.update({ text: "mine" });
    await act(async () => {
      await beginClone(source, input);
      finishClone(done.id, forgeId + "/p1", source);
    });
    expect(memoryFor(forgeId).project ?? draft.project).toBe(original);
  });

  test("connecting an inactive machine keeps what was typed on its saved route", async () => {
    const { machines, b } = await setup();
    act(() => machines.set([local, { ...forge, active: false }]));
    act(() => openAddProject("elsewhere", forgeId));
    change(field(), "/my-work");
    fireEvent.click(button("Connect"));
    expect(machines.mocks.connect).toHaveBeenCalledExactlyOnceWith(forgeId);
    act(() => machines.set([local, forge]));
    await waitFor(() => expect(b.waiting()).toContain("directory.subscribe"));
    await act(async () => b.subscribed(1, directory));
    expect(field().value).toBe("/my-work");
    const typed = () => b.requests.find((r) => r.method === "folders.list" && r.params);
    await waitFor(() => expect(typed()?.params).toEqual({ path: "/", hidden: false }));
    await act(async () =>
      b.replyTo(
        "folders.list",
        result({
          path: "/",
          home: input.parent,
          parent: null,
          entries: [{ name: "my-work", git: true, link: false, readable: true }],
          truncated: false,
        }),
      ),
    );
    fireEvent.click(button("my-work"));
    expect(b.requests.find((r) => r.method === "projects.add")?.params).toEqual({
      path: "/my-work",
    });
  });
});
