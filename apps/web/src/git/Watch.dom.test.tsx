import { actionButton } from "../test/forge";
import { forgeRegion } from "./PullRequestSection";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import type { PullRequestSummary, Result } from "@whaleshark/protocol";
import { createMockForgeSource } from "../forge/mock-source";
import { showView } from "../history/history";
import { failed, ok, type Outcome } from "../sessions/project-actions";
import { deferred } from "../test/agents";
import { head, openSession, repositoryOf, startPullRequest } from "../test/git";
import { SourceProvider } from "../sessions/data";
import { createMockSource } from "../sessions/mock";
import { connectedState, liveSource } from "../test/server";
import { project, session } from "../test/sessions";
import { userItem } from "../test/timeline";
import { sampleLink, summaryOf } from "./mock-pull-requests";
import type { MockRepositoryInit } from "./mock-repository";
import { Watch, type WatchTarget } from "./Watch";

const repository = { forge: "github", owner: "stored", name: "project" } as const;
const pullRequest = sampleLink(100, head);
const summary = summaryOf(pullRequest);
const name = "Watch pull request #100";
const description =
  "Wake the session's agent when a check fails or someone comments. Stops after five wakes in a row that did not fix it.";
const control = () => screen.getByRole("switch", { name, description });
const checked = (element = control()) => element.getAttribute("aria-checked");
const click = async (el = control()) => {
  await act(async () => {
    fireEvent.click(el);
  });
};
const start = (change: MockRepositoryInit = {}) =>
  startPullRequest({
    repositories: {
      s1: repositoryOf({ pullRequest, linkedRepository: repository, ...change }),
      s2: repositoryOf({ pullRequest }),
    },
  });
const pending = () => deferred<Outcome<Result<"pullRequests.watch">>>();
const active = {
  on: true,
  by: "person",
  state: "on",
  since: 1,
  wakes: 0,
  pending: 0,
  lastWakeAt: null,
} as const;
const forge = async (project = "p1") =>
  act(async () =>
    showView({ kind: "forge", project, machine: "local", tab: "pullRequests", item: "100" }),
  );

test("Tab and held keys keep focus, a double click sends only once even on immediate success, a failed turn-off restores the watch, and stray or composing presses cannot toggle", async () => {
  const { sessions, user, git } = await start();
  const send = vi.spyOn(sessions, "watch");
  const button = control();
  expect(checked()).toBe("false");
  button.focus();
  await user.tab({ shift: true });
  expect(document.activeElement).not.toBe(button);
  await user.tab();
  expect(document.activeElement).toBe(button);
  await user.keyboard("[Space>4/]");
  expect(document.activeElement).toBe(button);
  expect(checked()).toBe("true");
  expect(screen.getByText("Watching.")).toBeTruthy();
  await user.dblClick(button);
  expect(checked()).toBe("false");
  expect(send.mock.calls).toEqual(
    [true, false].map((on) => [{ session: "s1", repository, number: 100, on }]),
  );
  act(() => git.setConnected(false));
  expect(control().getAttribute("aria-disabled")).toBe("true");
  expect(screen.getByText(/^Not connected to /)).toBeTruthy();
  await click();
  await act(async () => git.setConnected(true));
  expect(send).toHaveBeenCalledTimes(2);
  expect(control().getAttribute("aria-disabled")).not.toBe("true");
  control().focus();
  await user.keyboard("[Enter>4/]");
  expect(send).toHaveBeenCalledTimes(3);
  expect(checked()).toBe("true");
  send.mockResolvedValueOnce(failed("Could not turn off."));
  await click();
  expect(checked()).toBe("true");
  expect(screen.getByText("Could not turn off.")).toBeTruthy();

  const sent = send.mock.calls.length;
  const toggle = control();
  toggle.focus();
  await act(async () => {
    fireEvent.keyDown(toggle, { key: " ", repeat: true });
    fireEvent.keyUp(toggle, { key: " " });
  });
  await act(async () => {
    fireEvent.keyDown(toggle, { key: " " });
    toggle.blur();
    toggle.focus();
    fireEvent.keyUp(toggle, { key: " " });
  });
  await act(async () => {
    fireEvent.keyDown(toggle, { key: " " });
    fireEvent.keyUp(toggle, { key: " ", isComposing: true });
  });
  expect(send).toHaveBeenCalledTimes(sent);
  for (const key of ["Enter", " "]) {
    for (const isComposing of [true, false]) {
      await act(async () => {
        fireEvent.keyDown(toggle, { key, isComposing });
        fireEvent.keyUp(toggle, { key, isComposing });
      });
    }
  }
  expect(send.mock.calls.slice(sent).map(([p]) => p.on)).toEqual([false, true]);
});

test("pending is immediate and survives a rename, a newer directory stop wins without swallowing a closed error, and no-op replies reconcile without events", async () => {
  const { sessions, git } = await start();
  const answer = pending();
  const send = vi.spyOn(sessions, "watch").mockReturnValueOnce(answer.promise);
  control().focus();
  await click();
  expect(checked()).toBe("true");
  expect(document.activeElement).toBe(control());
  expect(control().getAttribute("aria-disabled")).toBe("true");
  await click();
  expect(send).toHaveBeenCalledTimes(1);
  await act(async () =>
    sessions.setPullRequest("s1", {
      ...summary,
      watch: { state: "stopped", wakes: 5, reason: "five-wakes" },
    }),
  );
  expect(checked()).toBe("false");
  await act(async () => answer.resolve(ok({ watch: active })));
  expect(checked()).toBe("false");
  expect(screen.getByText("Stopped after five wakes in a row did not fix it.")).toBeTruthy();
  send.mockResolvedValueOnce(ok({ watch: active })).mockResolvedValueOnce(ok({ watch: null }));
  await click();
  expect(checked()).toBe("true");
  await click();
  expect(checked()).toBe("false");
  expect(screen.queryByText(/Watching\.|Stopped after/)).toBeNull();

  const renamed = pending();
  send.mockReturnValueOnce(renamed.promise);
  await click();
  const row = sessions.getState()!.sessions.find((s) => s.id === "s1")!;
  await act(async () => sessions.put({ sessions: [{ ...row, title: "Renamed" }] }));
  expect(checked()).toBe("true");
  await act(async () => renamed.resolve(ok({ watch: active })));
  expect(checked()).toBe("true");

  const closing = pending();
  send.mockReturnValueOnce(closing.promise);
  const refresh = vi.spyOn(git, "refreshPullRequest");
  await click();
  git.edit("s1", (repo) => {
    repo.pullRequest = { ...pullRequest, state: "closed" };
  });
  await act(async () =>
    sessions.setPullRequest("s1", {
      ...summary,
      state: "closed",
      watch: { state: "stopped", reason: "closed", wakes: 1 },
    }),
  );
  await act(async () => closing.resolve(failed("Closed remotely.", "pull_request_closed")));
  expect(refresh).toHaveBeenCalledWith("s1", true);
  expect(screen.getByText("Closed remotely.")).toBeTruthy();
  expect(screen.getByText("Stopped: closed.")).toBeTruthy();
  expect(screen.queryByRole("switch", { name })).toBeNull();
});

test("all watch states update one persistent live line including changes made on another client", async () => {
  const { sessions } = await start({ pullRequest: { ...pullRequest, state: "draft" } });
  const unknown = "Watching is in a state this app does not know.";
  let region: Element | null = null;
  const cases: [PullRequestSummary["watch"], string, boolean][] = [
    ...[0, 1, 2].map((wakes): [PullRequestSummary["watch"], string, boolean] => [
      { state: "on", wakes },
      wakes === 0
        ? "Watching."
        : wakes === 1
          ? "Watching. Woken once."
          : `Watching. Woken ${wakes} times in a row.`,
      true,
    ]),
    [
      {
        state: "paused",
        wakes: 1,
        reason: "rate-limited",
        until: new Date(2026, 0, 1, 14, 5).getTime(),
      },
      "Paused: GitHub's rate limit is used up until 14:05.",
      true,
    ],
    [
      { state: "paused", wakes: 1, reason: "signed-out" },
      "Paused: gh is not signed in on local.",
      true,
    ],
    [
      { state: "paused", wakes: 1, reason: "unavailable" },
      "Paused: the pull request could not be checked. Trying again.",
      true,
    ],
    [
      { state: "stopped", wakes: 5, reason: "five-wakes" },
      "Stopped after five wakes in a row did not fix it.",
      false,
    ],
    [{ state: "on", wakes: 0, reason: "future" }, unknown, true],
    [{ state: "stopped", wakes: 0, reason: "future" }, unknown, false],
    [{ state: "other", wakes: 0 }, unknown, false],
  ];
  for (const [watch, text, on] of cases) {
    await act(async () => sessions.setPullRequest("s1", { ...summary, state: "draft", watch }));
    const el = screen.getByText(text);
    region ??= el;
    expect(el).toBe(region);
    expect(el.getAttribute("aria-live")).toBe("polite");
    expect(checked()).toBe(String(on));
    expect(control().getAttribute("aria-disabled") === "true").toBe(watch?.state === "other");
  }
  for (const state of ["merged", "closed"] as const) {
    await act(async () =>
      sessions.setPullRequest("s1", {
        ...summary,
        state,
        watch: { state: "stopped", wakes: 1, reason: state },
      }),
    );
    expect(screen.queryByRole("switch", { name })).toBeNull();
    expect(screen.getByText("Stopped: " + state + ".")).toBe(region);
  }
  for (const pull of [{ ...summary, watch: undefined }, { ...summary, number: 101 }, null]) {
    await act(async () => sessions.setPullRequest("s1", pull));
    expect(screen.queryByRole("switch", { name })).toBeNull();
  }
});

test("a refused watch restores the switch and applies the matching recovery", async () => {
  const { sessions, git } = await start();
  const refresh = vi.spyOn(git, "refreshPullRequest");
  const reloadDirectory = vi.fn();
  sessions.reloadDirectory = reloadDirectory;
  const send = vi.spyOn(sessions, "watch");
  for (const code of [
    "limit_reached",
    "forge_conflict",
    "not_found",
    "uncertain",
    "unknown_method",
  ]) {
    refresh.mockClear();
    reloadDirectory.mockClear();
    send.mockResolvedValueOnce(failed("Rejected\u202e.", code));
    await click();
    expect(checked()).toBe("false");
    if (code === "unknown_method") expect(screen.getByText(/Update the server/)).toBeTruthy();
    else expect(screen.getByRole("alert").querySelector("[data-hidden-character]")).toBeTruthy();
    if (code === "uncertain")
      expect(screen.getByRole("alert").textContent).toContain("may have happened");
    expect(refresh).toHaveBeenCalledTimes(code === "forge_conflict" ? 1 : 0);
    expect(reloadDirectory).toHaveBeenCalledTimes(code === "not_found" ? 1 : 0);
  }
});

test("watch labels use historical canonical ids on fetched and live messages, alongside notices and ordinary authors", async () => {
  const { sessions } = await start();
  await openSession("s2");
  sessions.write("s1", userItem(1, "**failed**", { automatic: "watch", automaticId: "12" }));
  await openSession("s1");
  const article = (name: string) => screen.getByRole("article", { name });
  expect(article("From watching #12").querySelector("strong")?.textContent).toBe("failed");
  await act(async () => {
    sessions.setPullRequest("s1", { ...summary, number: 20 });
    sessions.write("s1", { id: "notice", time: 1, kind: "notice", text: "Relinked." });
    for (const [index, automaticId] of [
      "1",
      "2147483647",
      undefined,
      "01",
      "2147483648",
      "1\n",
    ].entries())
      sessions.write("s1", userItem(index + 2, "Message", { automatic: "watch", automaticId }));
    for (const [index, automatic] of [
      undefined,
      "future",
      "limit-reset",
      "job-ended",
      "schedule",
    ].entries())
      sessions.write("s1", userItem(index + 20, "Ordinary", { automatic, automaticId: "100" }));
  });
  await screen.findByRole("article", { name: "From watching #1" });
  for (const n of [1, 12, 2147483647]) expect(article("From watching #" + n)).toBeTruthy();
  expect(screen.getAllByRole("article", { name: "From watching a pull request" })).toHaveLength(4);
  expect(screen.getAllByRole("article", { name: "You" })).toHaveLength(2);
  expect(screen.getByRole("article", { name: /Sent by .*automation/ })).toBeTruthy();
  expect(article("Sent when a job ended")).toBeTruthy();
  expect(article("Sent by Whaleshark after the limit reset")).toBeTruthy();
  expect(screen.getByRole("note", { name: "Session notice" }).textContent).toContain("Relinked.");
});

test("the forge shares busy state with Git and discards replies after returning to a view", async () => {
  const { sessions } = await start({
    linkedRepository: { forge: "github", owner: "example", name: "p1" },
  });
  const answer = pending();
  const send = vi.spyOn(sessions, "watch").mockReturnValueOnce(answer.promise);
  sessions.forge = () => createMockForgeSource("p1", "s1");
  await click();
  await forge();
  const other = screen.getByRole("switch", { name: name + " for Alpha", description });
  expect(other.getAttribute("aria-disabled")).toBe("true");
  expect(checked(other)).toBe("true");
  await click(other);
  await openSession("s1");
  await act(async () => answer.resolve(failed("Late.")));
  expect(send).toHaveBeenCalledTimes(1);
  expect(screen.queryByText("Late.")).toBeNull();
  expect(checked()).toBe("false");
});

test("only returned session links on the detail get switches, at most ten, independently addressed", async () => {
  const { sessions } = await start({ linkedRepository: forgeRepository });
  const rows = Array.from({ length: 11 }, (_, i) =>
    session("s" + i, { title: "Title " + i, pullRequest: summary }),
  );
  sessions.put({ sessions: rows });
  for (const row of rows) sessions.setGitLink(row.id, summary, forgeRepository);
  const mock = createMockForgeSource("p1");
  const read = mock.pullRequest;
  mock.pullRequest = async (p) => {
    const result = await read(p);
    if (result.ok) result.value.pullRequest.sessions = rows.map((s) => s.id);
    return result;
  };
  sessions.forge = () => mock;
  const send = vi.spyOn(sessions, "watch");
  await forge();
  const region = within(screen.getByRole("region", { name: "Forge" }));
  const switches = () => region.getAllByRole("switch", { name: /Watch pull request/ });
  expect(switches()).toHaveLength(10);
  for (const i of [0, 1]) {
    const el = region.getByRole("switch", { name: name + " for Title " + i, description });
    await click(el);
    expect(send).toHaveBeenLastCalledWith({
      repository: { forge: "github", owner: "example", name: "p1" },
      session: "s" + i,
      number: 100,
      on: true,
    });
    expect(checked(el)).toBe("true");
    await click(el);
    expect(checked(el)).toBe("false");
  }
  await act(async () => {
    sessions.remove({ sessions: ["s2"] });
    sessions.put({ sessions: [{ ...rows[3]!, archivedAt: 1 }] });
    sessions.setPullRequest("s4", { ...summary, number: 99 });
  });
  expect(switches()).toHaveLength(7);
});

test("an old answer is retired across a machine, session, connection, link, project or repository change and return", async () => {
  const { sessions, git } = await start();
  const send = vi.spyOn(sessions, "watch");
  for (const [index, kind] of [
    "machine",
    "session",
    "connection",
    "link",
    "project",
    "repository",
  ].entries()) {
    const reply = pending();
    send.mockReturnValueOnce(reply.promise);
    await click();
    expect(send).toHaveBeenCalledTimes(index + 1);
    if (kind === "session") {
      await openSession("s2");
      await openSession("s1");
    } else if (kind === "machine") {
      for (const machine of ["another", "sample"]) await act(async () => git.setMachine(machine));
    } else if (kind === "connection") {
      for (const connected of [false, true]) await act(async () => git.setConnected(connected));
    } else if (kind === "project") {
      const original = sessions.getState()!.sessions.find((row) => row.id === "s1")!;
      for (const project of ["p2", "p1"])
        await act(async () => sessions.put({ sessions: [{ ...original, project }] }));
    } else if (kind === "repository") {
      for (const owner of ["another", repository.owner]) {
        git.edit("s1", (repo) => {
          repo.linkedRepository = { ...repository, owner };
        });
        await act(async () => {
          window.dispatchEvent(new Event("focus"));
        });
      }
    } else {
      for (const number of [101, 100])
        await act(async () => sessions.setPullRequest("s1", { ...summary, number }));
    }
    await act(async () => reply.resolve(ok({ watch: active })));
    expect(checked()).toBe("false");
    expect(send).toHaveBeenCalledTimes(index + 1);
  }
});

test("a stale forge reading cannot dispatch and refreshes conflicts on the current item", async () => {
  const { sessions } = await start();
  const mock = createMockForgeSource("p1", "s1");
  sessions.forge = () => mock;
  const send = vi
    .spyOn(sessions, "watch")
    .mockResolvedValue(failed("Link changed.", "forge_conflict"));
  const read = vi.spyOn(mock, "pullRequest");
  await forge();
  const button = () => screen.getByRole("switch", { name: name + " for Alpha" });
  await click(button());
  expect(screen.getByText("Link changed.")).toBeTruthy();
  expect(read).toHaveBeenLastCalledWith({ number: 100, refresh: true });
  read.mockResolvedValueOnce(failed("Failed to load."));
  await click(actionButton(screen.getByRole("region", { name: "Forge" }), "Refresh"));
  await click(button());
  expect(send).toHaveBeenCalledOnce();
});

test("a Git reconnect waits for the stored link, a refresh preserves a watch across a changed push remote, and a failed link check says why", async () => {
  const { git, sessions } = await start();
  const send = vi.spyOn(sessions, "watch");
  git.setHold(["getPullRequest"]);
  act(() => git.setConnected(false));
  await act(async () => git.setConnected(true));
  await click();
  expect(send).not.toHaveBeenCalled();
  git.edit("s1", (repo) => {
    repo.destination = { ...repository, owner: "other" };
  });
  git.setHold([]);
  await act(async () => git.pending()[0]!.release());
  await click();
  expect(send).toHaveBeenCalledExactlyOnceWith({
    session: "s1",
    number: 100,
    repository,
    on: true,
  });
  await gitRefresh();
  expect(checked()).toBe("true");
  git.fail({ action: "getPullRequest", message: "Cannot verify.", code: "not_found" });
  await click();
  expect(send).toHaveBeenCalledOnce();
  expect(screen.getByText("Cannot verify.")).toBeTruthy();
});

test("a closed Git link leaves its explanation without a switch even with a lagging open summary", async () => {
  const { sessions } = await start({ pullRequest: { ...pullRequest, state: "closed" } });
  await act(async () =>
    sessions.setPullRequest("s1", {
      ...summary,
      watch: { state: "stopped", reason: "closed", wakes: 0 },
    }),
  );
  expect(screen.queryByRole("switch", { name })).toBeNull();
  expect(screen.getByText("Stopped: closed.")).toBeTruthy();
});

const gitRefresh = () =>
  click(actionButton(screen.getByRole("region", { name: forgeRegion(100) }), "Refresh"));
const forgeRefresh = () =>
  click(actionButton(screen.getByRole("region", { name: "Forge" }), "Refresh"));
const forgeSwitch = () => screen.getByRole("switch", { name: name + " for Alpha" });
const otherRepository = { ...repository, owner: "replacement" };
const forgeRepository = { forge: "github", owner: "example", name: "p1" } as const;

test("Git refuses the previous repository after a same-number relink with a held reading", async () => {
  const { git, sessions } = await start();
  const send = vi.spyOn(sessions, "watch");
  git.edit("s1", (repo) => {
    repo.linkedRepository = otherRepository;
  });
  git.setHold(["getPullRequest"]);
  await act(async () => sessions.setPullRequest("s1", { ...summary, pending: 1 }));
  await click();
  expect(send).not.toHaveBeenCalled();
  git.setHold([]);
  await act(async () => {
    for (const call of git.pending()) call.release();
  });
  expect(send).not.toHaveBeenCalled();
});

test("Forge verifies the current session link before sending, and a failed lookup or an eleventh link cannot authorize it", async () => {
  const { sessions } = await start({ linkedRepository: forgeRepository });
  const mock = createMockForgeSource("p1", "s1");
  sessions.forge = () => mock;
  const send = vi.spyOn(sessions, "watch");
  await forge();
  const original = mock.pullRequest.bind(mock);
  const read = vi.spyOn(mock, "pullRequest");
  for (const kind of ["repository", "number", "closed", "unlinked"]) {
    const result = await original({ number: 100 });
    if (!result.ok) throw Error();
    const { pullRequest: p } = result.value;
    if (kind === "unlinked") p.sessions = [];
    if (kind === "repository") result.value.repository = otherRepository;
    if (kind === "number") p.number++;
    if (kind === "closed") p.state = "closed";
    read.mockResolvedValueOnce(result);
    await click(forgeSwitch());
    expect(send).not.toHaveBeenCalled();
  }
  const eleventh = await original({ number: 100 });
  if (!eleventh.ok) throw Error();
  eleventh.value.pullRequest.sessions = [...Array.from({ length: 10 }, (_, i) => String(i)), "s1"];
  read.mockResolvedValueOnce(failed("Lookup failed.")).mockResolvedValueOnce(eleventh);
  await click(forgeSwitch());
  expect(screen.getByText("Lookup failed.")).toBeTruthy();
  await click(forgeSwitch());
  expect(send).not.toHaveBeenCalled();
});

test.each(["Git", "Forge"])(
  "%s keeps a no-event result and uncertain failure across unchanged reads",
  async (view) => {
    const { sessions } = await start({ linkedRepository: forgeRepository });
    sessions.forge = () => createMockForgeSource("p1", "s1");
    if (view === "Forge") await forge();
    const button = view === "Forge" ? forgeSwitch : control;
    const refresh =
      view === "Forge"
        ? forgeRefresh
        : () =>
            act(async () => {
              window.dispatchEvent(new Event("focus"));
            });
    const reply = pending();
    const send = vi.spyOn(sessions, "watch").mockReturnValueOnce(reply.promise);
    await click(button());
    expect(send).toHaveBeenCalledOnce();
    await refresh();
    await act(async () => reply.resolve(ok({ watch: active })));
    expect(checked(button())).toBe("true");
    await refresh();
    expect(checked(button())).toBe("true");
    const lost = pending();
    send.mockReturnValueOnce(lost.promise);
    await click(button());
    await refresh();
    await act(async () => lost.resolve(failed("Lost.", "uncertain")));
    expect(screen.getByRole("alert").textContent).toContain("may have happened");
    await refresh();
    expect(screen.getByRole("alert").textContent).toContain("may have happened");
  },
);

test("a rename preserves the limit error and another client's watch clears it", async () => {
  const { sessions } = await start();
  const reply = pending();
  vi.spyOn(sessions, "watch").mockReturnValueOnce(reply.promise);
  await click();
  await act(async () =>
    sessions.put({ sessions: [session("s1", { title: "Renamed", pullRequest: { ...summary } })] }),
  );
  await act(async () => reply.resolve(failed("Limit reached.", "limit_reached")));
  expect(screen.getByText("Limit reached.")).toBeTruthy();
  await act(async () => sessions.setPullRequest("s1", { ...summary, watch: active }));
  expect(checked()).toBe("true");
  expect(screen.queryByText("Limit reached.")).toBeNull();
});

test("an account lookup failure leaves a signed-out paused watch switchable", async () => {
  const { git, sessions } = await start();
  await act(async () =>
    sessions.setPullRequest("s1", {
      ...summary,
      watch: { state: "paused", reason: "signed-out", wakes: 0 },
    }),
  );
  git.fail({ action: "account", code: "forge_signed_out", message: "Account failed." });
  await gitRefresh();
  expect(screen.getByText("Account failed.")).toBeTruthy();
  const send = vi.spyOn(sessions, "watch");
  await click();
  expect(send).toHaveBeenCalledExactlyOnceWith({
    session: "s1",
    number: 100,
    repository,
    on: false,
  });
});

test("Forge rechecks detail activity after verifying the link", async () => {
  const { sessions } = await start({ linkedRepository: forgeRepository });
  const mock = createMockForgeSource("p1", "s1");
  sessions.forge = () => mock;
  const send = vi.spyOn(sessions, "watch");
  await forge();
  const result = await mock.pullRequest({ number: 100 });
  const verify = deferred<typeof result>();
  const refresh = deferred<typeof result>();
  const read = vi
    .spyOn(mock, "pullRequest")
    .mockReturnValueOnce(verify.promise)
    .mockReturnValueOnce(refresh.promise);
  await click(forgeSwitch());
  expect(read).toHaveBeenCalledOnce();
  await forgeRefresh();
  await act(async () => verify.resolve(result));
  expect(send).not.toHaveBeenCalled();
  await act(async () => refresh.resolve(result));
});

const shortRepository = { forge: "github", owner: "a", name: "b" } as const;
const params = { session: "s", number: 1, on: true, repository: shortRepository };
const max = {
  session: "😀".repeat(200),
  number: 2147483647,
  repository: { forge: "github", owner: "😀".repeat(39), name: "😀".repeat(100) },
  on: true,
} as const;
const link = {
  number: 1,
  state: "open",
  checks: "none",
  pending: 0,
  failed: 0,
  watch: null,
} as const;

function fixture() {
  const source = createMockSource({
    projects: [project("p1")],
    sessions: [session("s", { pullRequest: link }), session("t", { pullRequest: link })],
  });
  const target = {
    state: "open",
    number: 1,
    repository: shortRepository,
    current: () => true,
    refresh: vi.fn(),
    identity: source,
    verify: async () => ok(true),
  };
  const [row, other] = source.getState()!.sessions;
  return { source, target, row: row!, other: other! };
}

test("watch checks the method bounds before dispatch, counting code points", async () => {
  const { source, target } = fixture();
  const send = vi.spyOn(source, "watch");
  const { rerender } = render(<></>);
  const draw = (value: {
    session: string;
    number: number;
    repository: WatchTarget["repository"];
  }) => {
    const { number, session: id, repository } = value;
    source.put({ sessions: [session(id, { pullRequest: { ...link, number } })] });
    const row = source.getState()!.sessions.find((s) => s.id === id)!;
    rerender(
      <SourceProvider source={source}>
        <Watch session={row} target={{ ...target, number, repository }} />
      </SourceProvider>,
    );
  };
  for (const value of [params, max]) {
    draw(value);
    await act(async () => {
      fireEvent.click(screen.getByRole("switch"));
    });
    expect(send).toHaveBeenLastCalledWith(value);
  }
  for (const change of [
    { number: 0 },
    { repository: null },
    { repository: { ...max.repository, owner: max.repository.owner + "x" } },
  ]) {
    draw({ ...params, ...change });
    expect(screen.queryByRole("switch")).toBeNull();
  }
  expect(send).toHaveBeenCalledTimes(2);
});

test("the session transport binds its 45 second write, never retries a lost reply, and needs a live connection", async () => {
  const { source, fake } = await liveSource();
  const method = "pullRequests.watch";
  expect(await source.watch({ ...params, number: 0 })).toMatchObject({
    ok: false,
    failure: { code: "invalid_params" },
  });
  for (const reason of ["timeout", "invalid", "connection_lost", "not_connected"] as const) {
    const result = source.watch(params);
    expect(fake.requests).toMatchObject([
      { method, params, options: { connection: 1, timeoutMs: 45000 } },
    ]);
    fake.replyTo(method, { outcome: "failure", reason });
    expect(await result).toMatchObject({
      ok: false,
      failure: { code: reason === "not_connected" ? reason : "uncertain" },
    });
    expect(fake.waiting()).toEqual([]);
  }
  const wrong = source.watch(params);
  fake.replyTo(method, { outcome: "result", connection: 2, result: { watch: null } });
  expect(await wrong).toMatchObject({ ok: false, failure: { code: "uncertain" } });
  const error = source.watch(params);
  fake.replyTo(method, { outcome: "error", code: "limit_reached", message: "Full." });
  expect(await error).toEqual({ ok: false, failure: { code: "limit_reached", message: "Full." } });
  source.close();
  expect(await source.watch(params)).toMatchObject({
    ok: false,
    failure: { code: "not_connected" },
  });
  expect(fake.waiting()).toEqual([]);

  const next = await liveSource();
  const reply = next.source.watch(params);
  next.fake.setState(connectedState(2));
  next.fake.replyTo(method, { outcome: "result", connection: 1, result: { watch: null } });
  expect(await reply).toMatchObject({ ok: false, failure: { code: "uncertain" } });
  expect(await next.source.watch(params)).toMatchObject({
    ok: false,
    failure: { code: "not_connected" },
  });
  expect(next.fake.waiting()).not.toContain(method);
  next.source.close();
});

test("a replacement source retires a request even if the original source returns with the same row", async () => {
  const make = () =>
    createMockSource({
      projects: [project("p1")],
      sessions: [session("s", { pullRequest: link })],
    });
  const first = make();
  const second = make();
  const reply = deferred<Awaited<ReturnType<typeof first.watch>>>();
  const send = vi.spyOn(first, "watch").mockReturnValue(reply.promise);
  const target = {
    number: 1,
    state: "open",
    repository: shortRepository,
    current: () => true,
    identity: first,
    verify: async () => ok(true),
    refresh: vi.fn(),
  };
  const draw = (source: typeof first) => (
    <SourceProvider source={source}>
      <Watch session={source.getState()!.sessions[0]!} target={target} />
    </SourceProvider>
  );
  const { rerender } = render(draw(first));
  await act(async () => {
    fireEvent.click(screen.getByRole("switch"));
  });
  expect(send).toHaveBeenCalledOnce();
  rerender(draw(second));
  expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("false");
  rerender(draw(first));
  await act(async () =>
    reply.resolve({ ok: false, failure: { message: "Old source.", code: "forge_conflict" } }),
  );
  expect(target.refresh).not.toHaveBeenCalled();
  expect(screen.queryByText("Old source.")).toBeNull();
});

test("only a valid raw id on both the row and source machine can dispatch", async () => {
  const { source, target, row } = fixture();
  source.forMachine = () => source;
  source.machineId = "local";
  const send = vi.spyOn(source, "watch").mockResolvedValue({ ok: true, value: { watch: null } });
  const { rerender } = render(<></>);
  const draw = (id: string, machine: string) => {
    source.put({ sessions: [{ ...row, id, machine }] });
    rerender(
      <SourceProvider source={source}>
        <Watch session={source.getState()!.sessions.find((s) => s.id === id)!} target={target} />
      </SourceProvider>,
    );
  };
  for (const [id, machine] of [
    ["local/a", "different"],
    ["0123456789ab/a", "0123456789ab"],
    ["local/" + max.session + "a", "local"],
    ["s", "local"],
  ] as const) {
    draw(id, machine);
    expect(screen.queryByRole("switch")).toBeNull();
  }
  draw("local/" + max.session, "local");
  await act(async () => {
    fireEvent.click(screen.getByRole("switch"));
  });
  expect(send).toHaveBeenCalledExactlyOnceWith({ ...params, session: "local/" + max.session });
});

test("an unready session connection disables the control independently of the Git connection", async () => {
  const { source, target, row } = fixture();
  source.getConnection = () => ({
    source: "server",
    state: connectedState(1),
    machine: "local",
    live: false,
    tooOld: false,
  });
  const send = vi.spyOn(source, "watch");
  render(
    <SourceProvider source={source}>
      <Watch session={row} target={target} />
    </SourceProvider>,
  );
  const button = screen.getByRole("switch");
  expect(button.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(button);
  expect(send).not.toHaveBeenCalled();
});

test("a busy switch shows the requested position only for its link, connection and session", async () => {
  const { source, row, other, target } = fixture();
  let connection = source.getConnection();
  source.getConnection = () => connection;
  const held = deferred<Awaited<ReturnType<typeof source.watch>>>();
  const send = vi.spyOn(source, "watch").mockReturnValue(held.promise);
  const draw = (session = row, repo: WatchTarget["repository"] = shortRepository) => (
    <SourceProvider source={source}>
      <Watch session={session} target={{ ...target, repository: repo }} />
    </SourceProvider>
  );
  const { rerender } = render(draw());
  const button = () => screen.getByRole("switch");
  await act(async () => {
    fireEvent.click(button());
  });
  expect(button().getAttribute("aria-checked")).toBe("true");
  rerender(draw(row, { ...shortRepository, name: "replacement" }));
  expect(button().getAttribute("aria-checked")).toBe("false");
  expect(button().getAttribute("aria-disabled")).toBe("true");
  rerender(draw(other));
  expect(button().getAttribute("aria-disabled")).not.toBe("true");
  connection = { ...connection };
  rerender(draw());
  expect(button().getAttribute("aria-disabled")).not.toBe("true");
  await act(async () => {
    fireEvent.click(button());
  });
  expect(send).toHaveBeenCalledTimes(2);
  await act(async () => held.resolve({ ok: true, value: { watch: null } }));
});

test("an unmount, a visit elsewhere or a replaced row during link verification retires the send", async () => {
  for (const change of ["unmount", "replacement", "visit"]) {
    const { source, row, target } = fixture();
    const held = deferred<Awaited<ReturnType<NonNullable<WatchTarget["verify"]>>>>();
    const send = vi.spyOn(source, "watch");
    const verify = vi.fn(() => held.promise);
    const { unmount } = render(
      <SourceProvider source={source}>
        <Watch session={row} target={{ ...target, verify }} />
      </SourceProvider>,
    );
    fireEvent.click(screen.getByRole("switch"));
    expect(verify).toHaveBeenCalledOnce();
    if (change === "unmount") unmount();
    if (change === "visit") showView({ kind: "session", id: "different" });
    if (change === "replacement") source.put({ sessions: [{ ...row, archivedAt: 2 }] });
    await act(async () => held.resolve({ ok: true, value: true }));
    expect(send).not.toHaveBeenCalled();
    if (change !== "unmount") unmount();
  }
});
