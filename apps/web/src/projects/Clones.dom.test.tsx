import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { openSession } from "./open-session";
import { beginClone, finishClone } from "./followed-clones";
import { draftFor, uploaded } from "../composer";
import { createWorkspace } from "../machines/workspace";
import {
  getMemory,
  memoryFor,
  newSessionKey,
  proposalBlocked,
  proposeMessage,
  remember,
} from "../new-session";
import { unknownClone, type Clone, SourceProvider } from "../sessions";
import { createServerSource } from "../sessions/server-source";
import { ProjectsPage } from "../settings/ProjectsPage";
import { getOverlays, openAddProject, openSettings } from "../shell/overlays";
import { currentView, getHistory, renderApp, showView, toggleSidebar } from "../test/app";
import { changed, done, input, refused, running } from "../test/clones";
import { machinesConnected } from "../test/connections";
import { fakeMachines, forgeId, localSummary, sshSummary } from "../test/machines";
import {
  agent,
  sessionEntity,
  onLocal,
  connectedState,
  fakeServer,
  result,
  type FakeServer,
} from "../test/server";
import { restoreRealTimers } from "../test/timers";

const strip = () => within(document.querySelector<HTMLElement>("[data-clone-strip]")!);
const message = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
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
const revealOther = (fake: FakeServer) =>
  fake.changed(1, "e", 1, 2, [
    {
      kind: "project",
      id: "other",
      seq: 2,
      data: { name: "Other", path: "/other", trust: "ask" },
    },
  ]);
const reveal = (fake: FakeServer, previous = 1) =>
  fake.changed(1, "e", previous, previous + 1, [
    {
      kind: "project",
      id: done.project,
      seq: previous + 1,
      data: { name: "repo", path: "/real/repo", trust: "ask" },
    },
  ]);
const started = (fake: FakeServer) => fake.replyTo("projects.clone", result({ clone: done.id }));
const refresh = async (fake: FakeServer, jobs: Clone[]) => act(async () => changed(fake, jobs));

async function desktop(subscribe = true, features: string[] = []) {
  const fake = fakeServer(connectedState(1, "0", features, "local"), true);
  const source = createServerSource(fake.server);
  const { user } = renderApp({ source, desktop: {} });
  await act(async () => {});
  await act(async () => {
    fake.subscribed(1, directory);
    if (subscribe) fake.replyTo("clones.subscribe", result({ clones: [] }));
    openAddProject();
  });
  change(field(), " " + input.url + " ");
  return { fake, source, user };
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

test("the clone draft has immediate focus and a speed-only change does not hide a stall", async () => {
  const { fake } = await desktop();
  await press(fake);
  await act(async () => started(fake));
  expect(document.activeElement).toBe(message());
  change(message(), "Plan a change");
  vi.useFakeTimers();
  const job = {
    ...running(),
    name: "repo-2",
    phase: "receiving" as const,
    percent: 20,
    received: 2048,
    bytesPerSecond: 1024,
  };
  await refresh(fake, [job]);
  expect(screen.getByLabelText("Incoming folder").textContent).toBe("repo-2");
  expect(strip().getByText("Downloading · 20% · 2 KiB · 1 KiB/s")).toBeTruthy();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(9000);
  });
  await refresh(fake, [{ ...job, bytesPerSecond: 2048 }]);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(strip().getByText(/No progress/)).toBeTruthy();
  await refresh(fake, [{ ...job, percent: 21 }]);
  expect(strip().queryByText(/No progress/)).toBeNull();
  await refresh(fake, []);
  expect(strip().getByText(unknownClone)).toBeTruthy();
  expect(message().value).toBe("Plan a change");
});

async function queued(features: string[] = []) {
  const { fake, source } = await desktop(true, features);
  await press(fake);
  await act(async () => started(fake));
  await refresh(fake, [{ ...running(), phase: "receiving", percent: 20 }]);
  await act(async () => {
    for (const method of fake.waiting())
      if (method === "agents.list")
        fake.replyTo(method, result({ agents: [agent("fake", "Agent")] }));
  });
  change(message(), "First words");
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Send" }).disabled).toBe(false);
  await act(async () => {
    enter(message());
    enter(message());
  });
  expect(strip().getByText(/Will send/)).toBeTruthy();
  expect(fake.waiting()).not.toContain("sessions.start");
  return { fake, source };
}

test.each([true, false])(
  "the first message waits at 20 percent, directory first %s",
  async (first) => {
    const { fake, source } = await queued();
    const starts = vi.spyOn(source, "startSession");
    if (first) await act(async () => reveal(fake));
    else await refresh(fake, [done]);
    expect(starts).not.toHaveBeenCalled();
    if (first) await refresh(fake, [done]);
    else await act(async () => reveal(fake));
    await refresh(fake, [done]);
    expect(starts).toHaveBeenCalledTimes(1);
    expect(fake.requests.filter((r) => r.method === "sessions.start").map((r) => r.params)).toEqual(
      [expect.objectContaining({ project: done.project, agent: "fake" })],
    );
    const session = sessionEntity("new", 3);
    await act(async () => fake.replyTo("sessions.start", result({ session })));
    expect(fake.requests.filter((r) => r.method === "sessions.send").map((r) => r.params)).toEqual([
      expect.objectContaining({ session: "new", text: "First words" }),
    ]);
    await act(async () => {
      fake.changed(1, "e", 2, 3, [session]);
      fake.replyTo("sessions.send", result({}));
    });
    expect(currentView(getHistory())).toMatchObject({ kind: "session" });
  },
);

test.each(["folder", "local folder", "second clone", "issue"])(
  "opening New session keeps the first clone's waiting send (%s)",
  async (route) => {
    const { fake, source } = await queued();
    const starts = vi.spyOn(source, "startSession");
    await act(async () => revealOther(fake));
    const second = { ...running(2), url: "git@host:team/next.git", name: "next" };
    if (route === "second clone") {
      act(() => openAddProject());
      change(field(), second.url);
      await press(fake);
      await act(async () => fake.replyTo("projects.clone", result({ clone: second.id })));
      await refresh(fake, [running(), second]);
    } else if (route === "issue") {
      const reason = proposalBlocked("local");
      act(() =>
        proposeMessage(source, "local", "other", {
          text: "Fix issue 7",
          from: { project: "other", kind: "issue", number: 7 },
        }),
      );
      expect(reason).toContain("Edit");
    } else {
      await act(async () => openSession("other", route === "local folder" ? "local" : undefined));
    }
    expect(screen.getByLabelText("Incoming folder").textContent).toBe(input.name);
    expect(strip().getByText(/Will send/)).toBeTruthy();
    expect(message().value).toBe("First words");
    await refresh(fake, [done]);
    await act(async () => reveal(fake, 2));
    expect(starts).toHaveBeenCalledTimes(1);
    expect(fake.requests.find((r) => r.method === "sessions.start")?.params).toMatchObject({
      project: done.project,
    });
    const session = sessionEntity("new", 4);
    await act(async () => fake.replyTo("sessions.start", result({ session })));
    expect(fake.requests.filter((r) => r.method === "sessions.send").map((r) => r.params)).toEqual([
      expect.objectContaining({ session: "new", text: "First words" }),
    ]);
    await act(async () => {
      fake.changed(1, "e", 3, 4, [session]);
      fake.replyTo("sessions.send", result({}));
    });
  },
);

test("Edit allows a proposal in another folder and the clone can finish separately", async () => {
  const { fake, source } = await queued();
  await act(async () => revealOther(fake));
  fireEvent.click(strip().getByRole("button", { name: "Edit" }));
  expect(proposalBlocked("local")).toBeUndefined();
  const from = { project: "other", kind: "pullRequest" as const, number: 7 };
  act(() => proposeMessage(source, "local", "other", { text: "Review pull request 7", from }));
  await refresh(fake, [done]);
  await act(async () => reveal(fake, 2));
  expect(screen.queryByLabelText("Incoming folder")).toBeNull();
  expect(getMemory().project).toBe("other");
  expect(message().value).toBe("Review pull request 7");
  expect(draftFor(newSessionKey, "local").read().from).toEqual(from);
  expect(fake.waiting()).not.toContain("sessions.start");
});

test("a notice returns to the draft and completion leaves another session open", async () => {
  const { fake } = await queued();
  await act(async () => fake.changed(1, "e", 1, 2, [sessionEntity("old", 2)]));
  await act(async () => showView({ kind: "session", id: "old" }));
  const notice = card(within(screen.getByRole("complementary", { name: "Sidebar" })));
  fireEvent.click(notice.getByRole("button", { name: /Open draft/ }));
  expect(message().value).toBe("First words");
  expect(strip().getByText(/Will send/)).toBeTruthy();
  await act(async () => showView({ kind: "session", id: "old" }));
  const other = draftFor("old", "local");
  act(() => other.update({ text: "Unrelated draft" }));
  await refresh(fake, [done]);
  await act(async () =>
    fake.changed(1, "e", 2, 3, [
      { kind: "project", id: "p1", seq: 3, data: { name: "repo", path: "/repo", trust: "ask" } },
    ]),
  );
  const session = sessionEntity("background", 4);
  await act(async () => fake.replyTo("sessions.start", result({ session })));
  await act(async () => {
    fake.changed(1, "e", 3, 4, [session]);
    fake.replyTo("sessions.send", result({}));
  });
  expect(currentView(getHistory())).toMatchObject({ kind: "session", id: "old" });
  expect(other.read().text).toBe("Unrelated draft");
  expect(getMemory().draft).toBe("");
});

test("a background clone keeps Open draft until trust is answered", async () => {
  const { fake, source } = await queued(["project-places"]);
  const check = vi.spyOn(source, "holdsSomethingToTrust");
  await act(async () => fake.changed(1, "e", 1, 2, [sessionEntity("old", 2)]));
  await act(async () => showView({ kind: "session", id: "old" }));
  await refresh(fake, [done]);
  await act(async () => reveal(fake, 2));
  await act(async () => fake.replyTo("projects.toTrust", result({ holds: true })));
  expect(currentView(getHistory())).toMatchObject({ kind: "session", id: "old" });
  expect(screen.queryByRole("dialog", { name: "Trust this folder?" })).toBeNull();
  expect(fake.waiting()).not.toContain("sessions.start");
  const notice = card(within(screen.getByRole("complementary", { name: "Sidebar" })));
  expect(notice.getByText("Needs your answer")).toBeTruthy();
  fireEvent.click(notice.getByRole("button", { name: /Open draft/ }));
  const trust = screen.getByRole("dialog", { name: "Trust this folder?" });
  expect(trust.textContent).toContain("/real/repo");
  expect(fake.waiting()).not.toContain("projects.setTrust");
  fireEvent.click(within(trust).getByRole("button", { name: "Don't trust" }));
  expect(fake.requests.find((r) => r.method === "projects.setTrust")?.params).toEqual({
    project: done.project,
    trust: "untrusted",
  });
  expect(fake.waiting()).not.toContain("sessions.start");
  await act(async () => fake.replyTo("projects.setTrust", result({})));
  expect(screen.queryByRole("region", { name: /^Clone of/ })).toBeNull();
  expect(check).toHaveBeenCalledExactlyOnceWith(done.project);
  expect(fake.requests.filter((r) => r.method === "sessions.start").map((r) => r.params)).toEqual([
    expect.objectContaining({ project: done.project }),
  ]);
  const session = sessionEntity("new", 4);
  await act(async () => fake.replyTo("sessions.start", result({ session })));
  expect(fake.requests.filter((r) => r.method === "sessions.send").map((r) => r.params)).toEqual([
    expect.objectContaining({ session: "new", text: "First words" }),
  ]);
  await act(async () => {
    fake.changed(1, "e", 3, 4, [session]);
    fake.replyTo("sessions.send", result({}));
  });
});

test("a reconnect needs a fresh clone snapshot and an absent job keeps the words", async () => {
  const { fake } = await queued();
  await act(async () => fake.setState({ ...onLocal, state: "connecting" }));
  expect(strip().getByText("Disconnected")).toBeTruthy();
  await act(async () => fake.setState(connectedState(2)));
  await act(async () => fake.subscribed(2, directory));
  expect(fake.waiting()).not.toContain("sessions.start");
  await act(async () => fake.replyTo("clones.subscribe", result({ clones: [] }, 2)));
  expect(strip().getByText(unknownClone)).toBeTruthy();
  expect(message().value).toBe("First words");
  await act(async () => changed(fake, [done], 2));
  expect(fake.waiting()).not.toContain("sessions.start");
});

test("Edit withdraws a send and cancellation leaves a retry editable", async () => {
  const { fake } = await queued();
  fireEvent.click(strip().getByRole("button", { name: "Edit" }));
  change(message(), "Changed words");
  await act(async () => enter(message()));
  expect(strip().getByText(/Will send/)).toBeTruthy();
  fireEvent.click(strip().getByRole("button", { name: "Cancel" }));
  await refresh(fake, [{ ...running(), state: "cancelled", endedAt: 2 }]);
  expect(message().readOnly).toBe(false);
  fireEvent.click(strip().getByRole("button", { name: "Try again" }));
  await act(async () => fake.replyTo("projects.clone", result({ clone: running(2).id })));
  await refresh(fake, [done]);
  expect(strip().queryByText(unknownClone)).toBeNull();
  await refresh(fake, [done, { ...refused(2), gitDetails: "one\ntwo" }]);
  await act(async () => reveal(fake));
  expect(message().value).toBe("Changed words");
  expect(fake.waiting()).not.toContain("sessions.start");
  fireEvent.click(strip().getByRole("button", { name: "Details" }));
  expect(screen.getByRole("dialog", { name: "Clone details" }).textContent).toContain("one\ntwo");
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
  expect(strip().getByText("Downloading · 40%")).toBeTruthy();
  expect(getOverlays().addProject).toBeNull();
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

test.each(["running", "failed", "cancelled", "unknown"])(
  "opening another folder moves the editable draft away from the clone (%s)",
  async (state) => {
    const { fake } = await desktop();
    await press(fake);
    await act(async () => started(fake));
    await act(async () => revealOther(fake));
    await refresh(fake, [running()]);
    if (state === "failed") await refresh(fake, [refused()]);
    if (state === "cancelled")
      await refresh(fake, [{ ...running(), state: "cancelled", endedAt: 2 }]);
    if (state === "unknown") await refresh(fake, []);
    change(message(), "mine");
    const chips = uploaded([{ id: "u", name: "note", size: 1, kind: "file", mediaType: null }]);
    const draft = draftFor(newSessionKey, "local");
    act(() => draft.update({ chips }));
    await act(async () => openSession("other", state === "running" ? "local" : undefined));
    expect(screen.queryByLabelText("Incoming folder")).toBeNull();
    expect(screen.getByRole("combobox", { name: "Folder" }).textContent).toContain("Other");
    await refresh(fake, [done]);
    await act(async () => reveal(fake, 2));
    expect(getMemory().project).toBe("other");
    expect(message().value).toBe("mine");
    expect(draft.read().chips).toEqual(chips);
    expect(fake.waiting()).not.toContain("sessions.start");
  },
);

test("the folder picker can retarget an unknown clone without losing the message", async () => {
  const { fake, user } = await desktop();
  await press(fake);
  await act(async () => started(fake));
  await refresh(fake, [running()]);
  change(message(), "Keep this");
  await refresh(fake, []);
  await act(async () => reveal(fake));
  expect(strip().getByText(unknownClone)).toBeTruthy();
  await user.click(screen.getByRole("combobox", { name: "Folder" }));
  await user.click(await screen.findByRole("option", { name: "repo" }));
  expect(screen.queryByLabelText("Incoming folder")).toBeNull();
  expect(getMemory().project).toBe("p1");
  expect(message().value).toBe("Keep this");
  await act(async () => {
    fake.replyTo("worktrees.bases", {
      outcome: "error",
      code: "not_a_repository",
      message: "Not a repository",
    });
    for (const method of fake.waiting())
      if (method === "agents.list")
        fake.replyTo(method, result({ agents: [agent("fake", "Agent")] }));
  });
  await act(async () => enter(message()));
  expect(fake.requests.find((call) => call.method === "sessions.start")?.params).toMatchObject({
    project: "p1",
  });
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
  const failed = strip;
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

test("a cancelled clone retries the same address and keeps the diagnosis after newer clones push it out", async () => {
  const { fake } = await desktop();
  await press(fake);
  await act(async () => started(fake));
  await refresh(fake, [{ ...running(), state: "cancelled", endedAt: 2 }]);
  expect(strip().getByText(/Cloning stopped/)).toBeTruthy();
  fireEvent.click(strip().getByRole("button", { name: "Try again" }));
  expect(fake.requests.findLast((r) => r.method === "projects.clone")?.params).toEqual(input);
  const failure = { ...refused(20), message: "🐋".repeat(500) };
  await act(async () => fake.replyTo("projects.clone", result({ clone: failure.id })));
  await refresh(fake, [failure]);
  await refresh(fake, newerEndings);
  expect(strip().getByText(failure.message)).toBeTruthy();
  fireEvent.click(strip().getByRole("button", { name: "Details" }));
  expect(screen.getByRole("dialog", { name: "Clone details" }).textContent).toContain(
    failure.message,
  );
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
