import { gitStoreFor } from "./holder";
import { act, fireEvent, screen, within } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import type { PullRequestSummary, Result } from "@whaleshark/protocol";
import { createMockForgeSource } from "../forge/mock-source";
import { showView } from "../history/history";
import { failed, ok, type Outcome } from "../sessions/project-actions";
import { deferred } from "../test/agents";
import { head, openSession, repositoryOf, startPullRequest } from "../test/git";
import { session } from "../test/sessions";
import { userItem } from "../test/timeline";
import { sampleLink, summaryOf } from "./mock-pull-requests";
import type { MockRepositoryInit } from "./mock-repository";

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

test("Tab and held Space keep focus, and a double click sends only once even on immediate success", async () => {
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
});

test("pending is immediate, a newer directory stop wins, and nullable no-op replies reconcile without events", async () => {
  const { sessions } = await start();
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
});

test("all watch states update one persistent live line including changes made on another client", async () => {
  const { sessions } = await start({ pullRequest: { ...pullRequest, state: "draft" } });
  const unknown = "Watching is in a state this app does not know.";
  let region: Element | null = null;
  const cases: [PullRequestSummary["watch"], string, boolean][] = [
    ...[0, 1, 2, 3, 4, 5].map((wakes): [PullRequestSummary["watch"], string, boolean] => [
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
    [{ state: "paused", wakes: 0, reason: "future" }, unknown, true],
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

test.each([
  "limit_reached",
  "forge_conflict",
  "pull_request_closed",
  "session_archived",
  "not_found",
  "unknown_method",
  "uncertain",
])("%s restores the switch and applies the matching recovery", async (code) => {
  const { sessions, git } = await start();
  const refresh = vi.spyOn(git, "refreshPullRequest");
  sessions.reloadDirectory = vi.fn();
  vi.spyOn(sessions, "watch").mockResolvedValue(failed("Rejected\u202e.", code));
  await click();
  expect(checked()).toBe("false");
  if (code === "unknown_method") expect(screen.getByText(/Update the server/)).toBeTruthy();
  else expect(screen.getByRole("alert").querySelector("[data-hidden-character]")).toBeTruthy();
  if (code === "uncertain")
    expect(screen.getByRole("alert").textContent).toContain("may have happened");
  expect(refresh).toHaveBeenCalledTimes(
    ["forge_conflict", "pull_request_closed"].includes(code) ? 1 : 0,
  );
  expect(sessions.reloadDirectory).toHaveBeenCalledTimes(
    ["not_found", "session_archived"].includes(code) ? 1 : 0,
  );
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
      "",
      "01",
      "0",
      "-1",
      "1.0",
      "2147483648",
      "10000000000",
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
  expect(screen.getAllByRole("article", { name: "From watching a pull request" })).toHaveLength(9);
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

test.each(["machine", "session", "connection", "link", "project", "repository"])(
  "an old answer is retired across a %s change and return",
  async (kind) => {
    const { sessions, git } = await start();
    const reply = pending();
    const send = vi.spyOn(sessions, "watch").mockReturnValueOnce(reply.promise);
    await click();
    expect(send).toHaveBeenCalledOnce();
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
    expect(send).toHaveBeenCalledOnce();
  },
);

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
  await click(
    within(screen.getByRole("region", { name: "Forge" })).getByRole("button", { name: "Refresh" }),
  );
  await click(button());
  expect(send).toHaveBeenCalledOnce();
});

test("a Git reconnect waits for the stored link, and refreshing the mock preserves a watch across a changed push remote", async () => {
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
  await click(
    within(screen.getByRole("region", { name: "Pull request" })).getByRole("button", {
      name: "Refresh",
    }),
  );
  expect(checked()).toBe("true");
});

test.each(["closed", "merged"] as const)(
  "the %s Git link leaves its explanation without a switch even with a lagging open summary",
  async (state) => {
    const { sessions } = await start({ pullRequest: { ...pullRequest, state } });
    await act(async () =>
      sessions.setPullRequest("s1", {
        ...summary,
        watch: { state: "stopped", reason: state, wakes: 0 },
      }),
    );
    expect(screen.queryByRole("switch", { name })).toBeNull();
    expect(screen.getByText("Stopped: " + state + ".")).toBeTruthy();
  },
);

test("an immediate answer to held Enter changes once and a failed turn-off restores the watch", async () => {
  const { user, sessions } = await start();
  const send = vi.spyOn(sessions, "watch");
  control().focus();
  await user.keyboard("[Enter>4/]");
  expect(send).toHaveBeenCalledOnce();
  expect(checked()).toBe("true");
  send.mockResolvedValueOnce(failed("Could not turn off."));
  await click();
  expect(checked()).toBe("true");
  expect(screen.getByText("Could not turn off.")).toBeTruthy();
});

const gitRefresh = () =>
  click(
    within(screen.getByRole("region", { name: "Pull request" })).getByRole("button", {
      name: "Refresh",
    }),
  );
const forgeRefresh = () =>
  click(
    within(screen.getByRole("region", { name: "Forge" })).getByRole("button", { name: "Refresh" }),
  );
const forgeSwitch = () => screen.getByRole("switch", { name: name + " for Alpha" });
const otherRepository = { ...repository, owner: "replacement" };
const forgeRepository = { forge: "github", owner: "example", name: "p1" } as const;

test.each(["held", "identical"])(
  "Git refuses the previous repository after a same-number relink with a %s reading",
  async (mode) => {
    const { git, sessions } = await start();
    const send = vi.spyOn(sessions, "watch");
    git.edit("s1", (repo) => {
      repo.linkedRepository = otherRepository;
    });
    if (mode === "held") git.setHold(["getPullRequest"]);
    await act(async () =>
      sessions.setPullRequest("s1", mode === "held" ? { ...summary, pending: 1 } : { ...summary }),
    );
    await click();
    expect(send).not.toHaveBeenCalled();
    git.setHold([]);
    await act(async () => {
      for (const call of git.pending()) call.release();
    });
    expect(send).not.toHaveBeenCalled();
  },
);

test.each(["unlinked", "repository", "number", "closed"])(
  "Forge verifies the current session link before sending when the detail has changed (%s)",
  async (kind) => {
    const { sessions } = await start({ linkedRepository: forgeRepository });
    const mock = createMockForgeSource("p1", "s1");
    sessions.forge = () => mock;
    const send = vi.spyOn(sessions, "watch");
    await forge();
    const read = await mock.pullRequest({ number: 100 });
    if (!read.ok) throw Error();
    const { pullRequest: p } = read.value;
    if (kind === "unlinked") p.sessions = [];
    if (kind === "repository") read.value.repository = otherRepository;
    if (kind === "number") p.number++;
    if (kind === "closed") p.state = "closed";
    vi.spyOn(mock, "pullRequest").mockResolvedValue(read);
    await click(forgeSwitch());
    expect(send).not.toHaveBeenCalled();
  },
);

test.each(["Enter", " "])(
  "composition cannot activate %j or consume the next normal press",
  async (key) => {
    const { sessions } = await start();
    const send = vi.spyOn(sessions, "watch");
    const button = control();
    button.focus();
    for (const isComposing of [true, false]) {
      await act(async () => {
        fireEvent.keyDown(button, { key, isComposing });
        fireEvent.keyUp(button, { key, isComposing });
      });
    }
    expect(send.mock.calls.map(([p]) => p.on)).toEqual([true]);
  },
);

test("an orphan repeated Space and release cannot toggle", async () => {
  const { sessions } = await start();
  const send = vi.spyOn(sessions, "watch");
  const button = control();
  button.focus();
  await act(async () => {
    fireEvent.keyDown(button, { key: " ", repeat: true });
    fireEvent.keyUp(button, { key: " " });
  });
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

test("a directory stop wins the position without swallowing a closed error and forced refresh", async () => {
  const { git, sessions } = await start();
  const reply = pending();
  vi.spyOn(sessions, "watch").mockReturnValueOnce(reply.promise);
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
  await act(async () => reply.resolve(failed("Closed remotely.", "pull_request_closed")));
  expect(refresh).toHaveBeenCalledWith("s1", true);
  expect(screen.getByText("Closed remotely.")).toBeTruthy();
  expect(screen.getByText("Stopped: closed.")).toBeTruthy();
  expect(screen.queryByRole("switch", { name })).toBeNull();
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

test("the mock drops the old watch when the stored repository changes under the same number", async () => {
  const { git, sessions } = await start();
  await click();
  expect(checked()).toBe("true");
  git.edit("s1", (repo) => {
    repo.linkedRepository = otherRepository;
  });
  await gitRefresh();
  expect(checked()).toBe("false");
  expect(sessions.getState()!.sessions.find((s) => s.id === "s1")?.pullRequest?.watch).toBeNull();
});

test("the mock refuses a watch naming the wrong repository", async () => {
  const { sessions } = await start();
  expect(
    await sessions.watch({ session: "s1", number: 100, repository: otherRepository, on: true }),
  ).toMatchObject({ ok: false, failure: { code: "forge_conflict" } });
});

test.each(["detached", "connection"])(
  "Git retires a verified link before dispatch when the store changes (%s)",
  async (kind) => {
    const { git, sessions } = await start();
    const result = await git.getPullRequest("s1");
    const verification = deferred<typeof result>();
    const read = vi.spyOn(git, "getPullRequest").mockReturnValueOnce(verification.promise);
    const send = vi.spyOn(sessions, "watch");
    await click();
    expect(read).toHaveBeenCalledOnce();
    if (kind === "detached") vi.spyOn(gitStoreFor(git, "s1"), "isAttached").mockReturnValue(false);
    else vi.spyOn(git, "connection").mockReturnValue(42);
    await act(async () => verification.resolve(result));
    expect(send).not.toHaveBeenCalled();
  },
);

test.each(["repository", "number", "closed", "missing", "failed"])(
  "Git checks the exact stored link before writing (%s)",
  async (kind) => {
    const { git, sessions } = await start();
    const send = vi.spyOn(sessions, "watch");
    git.edit("s1", (repo) => {
      if (kind === "repository") repo.linkedRepository = { ...repository, name: "different" };
      if (kind === "number") repo.pullRequest = { ...pullRequest, number: 101 };
      if (kind === "closed") repo.pullRequest = { ...pullRequest, state: "merged" };
      if (kind === "missing") repo.linkedRepository = null;
    });
    if (kind === "failed")
      git.fail({ action: "getPullRequest", message: "Cannot verify.", code: "not_found" });
    await click();
    expect(send).not.toHaveBeenCalled();
    if (kind === "failed") expect(screen.getByText("Cannot verify.")).toBeTruthy();
  },
);

test.each(["retired", "reading"])(
  "Forge rechecks access and detail activity after verifying the link (%s)",
  async (kind) => {
    const { sessions } = await start({ linkedRepository: forgeRepository });
    let current = true;
    const mock = Object.assign(createMockForgeSource("p1", "s1"), { current: () => current });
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
    if (kind === "retired") current = false;
    else await forgeRefresh();
    await act(async () => verify.resolve(result));
    expect(send).not.toHaveBeenCalled();
    await act(async () => refresh.resolve(result));
  },
);

test("a failed verification and an eleventh returned link cannot authorize a Forge watch", async () => {
  const { sessions } = await start({ linkedRepository: forgeRepository });
  const mock = createMockForgeSource("p1", "s1");
  sessions.forge = () => mock;
  const send = vi.spyOn(sessions, "watch");
  await forge();
  const result = await mock.pullRequest({ number: 100 });
  if (!result.ok) throw Error();
  result.value.pullRequest.sessions = [...Array.from({ length: 10 }, (_, i) => String(i)), "s1"];
  vi.spyOn(mock, "pullRequest")
    .mockResolvedValueOnce(failed("Lookup failed."))
    .mockResolvedValueOnce(result);
  await click(forgeSwitch());
  expect(screen.getByText("Lookup failed.")).toBeTruthy();
  await click(forgeSwitch());
  expect(send).not.toHaveBeenCalled();
});

test("a Forge reply arriving during an unchanged refresh still reports uncertainty", async () => {
  const { sessions } = await start({ linkedRepository: forgeRepository });
  const mock = createMockForgeSource("p1", "s1");
  sessions.forge = () => mock;
  await forge();
  const result = await mock.pullRequest({ number: 100 });
  const answer = pending();
  vi.spyOn(sessions, "watch").mockReturnValueOnce(answer.promise);
  await click(forgeSwitch());
  const read = deferred<typeof result>();
  vi.spyOn(mock, "pullRequest").mockReturnValueOnce(read.promise);
  await forgeRefresh();
  await act(async () => answer.resolve(failed("Lost.", "uncertain")));
  await act(async () => read.resolve(result));
  expect(screen.getByRole("alert").textContent).toContain("may have happened");
});

test("a rename keeps the pending position and a no-event success for the same watch", async () => {
  const { sessions } = await start();
  const answer = pending();
  vi.spyOn(sessions, "watch").mockReturnValueOnce(answer.promise);
  await click();
  await act(async () =>
    sessions.put({ sessions: [session("s1", { title: "Renamed", pullRequest: { ...summary } })] }),
  );
  expect(checked()).toBe("true");
  await act(async () => answer.resolve(ok({ watch: active })));
  expect(checked()).toBe("true");
});

test("a Space press cannot cross a blur or a composing release", async () => {
  const { sessions } = await start();
  const send = vi.spyOn(sessions, "watch");
  const button = control();
  await act(async () => {
    button.focus();
    fireEvent.keyDown(button, { key: " " });
    button.blur();
    button.focus();
    fireEvent.keyUp(button, { key: " " });
  });
  await act(async () => {
    fireEvent.keyDown(button, { key: " " });
    fireEvent.keyUp(button, { key: " ", isComposing: true });
  });
  expect(send).not.toHaveBeenCalled();
});
