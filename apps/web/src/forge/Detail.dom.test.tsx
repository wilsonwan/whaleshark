import { act, fireEvent, screen, within } from "@testing-library/react";
import { beforeEach, afterEach, expect, test, vi } from "vite-plus/test";
import { draftFor, newSessionKey } from "../composer/drafts";
import { currentView, getHistory, goBack, goForward, showView } from "../history/history";
import { createMockSource } from "../sessions/mock";
import { failed, ok, type Outcome } from "../sessions/project-actions";
import { deferred } from "../test/agents";
import { renderApp, newSessionView } from "../test/app";
import { session, project } from "../test/sessions";
import { createMockForgeSource } from "./mock-source";
import { forgeActions } from "./navigation";
import type { Reply } from "./source";
import { appendFiles } from "./Files";
import { showEverythingInForge, workOnThis, actionButton } from "../test/forge";

beforeEach(showEverythingInForge);

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
function setup() {
  const source = createMockSource({ projects: [project("p1")], sessions: [session("s")] });
  const forge = createMockForgeSource("p1", "s");
  source.forge = () => forge;
  const send = vi.spyOn(source, "startSession");
  renderApp({ source });
  return { forge, send };
}
function value<T>(result: Outcome<T>) {
  if (!result.ok) throw Error(result.failure.message);
  return result.value;
}
const open = async (item = "100", tab: "pullRequests" | "runs" = "pullRequests") =>
  act(async () => {
    showView({ kind: "forge", project: "p1", machine: "local", tab, item });
  });
const region = () => screen.getByRole("region", { name: "Forge" });
const content = () => region().textContent!;
const click = async (el: HTMLElement) =>
  act(async () => {
    fireEvent.click(el);
  });
const button = (name: string | RegExp) => actionButton(region(), name);
const tab = (name: string) => click(within(region()).getByRole("tab", { name }));
const marks = () => region().querySelectorAll("[data-hidden-character]");
const hidden = "\u202e";
test("conversation reveals each field, limits links, pages and expands a single comment across threads", async () => {
  const { forge } = setup();
  const data = value(await forge.pullRequest({ number: 100 }));
  const p = data.pullRequest;
  const person = { login: "ada" + hidden };
  Object.assign(p, {
    title: "title" + hidden,
    author: person,
    head: "topic" + hidden,
    base: "base" + hidden,
    headCommit: "sha" + hidden,
    labels: [{ ...p.labels[0], name: "label" + hidden }],
    labelsMore: true,
    assignees: [person],
    assigneesMore: true,
    milestone: { title: "mile" + hidden },
    requestedReviewers: [person],
    mergeable: "unknown",
    autoMerge: true,
    threadsMore: true,
    reviews: [{ author: person, state: "approved", submittedAt: 1 }],
    sessions: ["s", ...Array.from({ length: 10 }, (_, i) => "missing" + i)],
  });
  p.body += hidden;
  const thread = p.threads[0]!;
  thread.commentsMore = true;
  thread.path = "file" + hidden;
  thread.comments = [{ ...p.commentPage.items[1]!, author: person, body: "**thread**" + hidden }];
  p.threads.unshift({
    ...thread,
    id: "resolved",
    resolved: true,
    outdated: true,
    comments: [],
    path: "later",
  });
  vi.spyOn(forge, "pullRequest").mockResolvedValue(ok(data));
  const more = vi.spyOn(forge, "comments");
  const expand = vi.spyOn(forge, "comment");
  await open();
  expect(region().querySelector("img,script,a[href^='javascript:']")).toBeNull();
  for (const text of ["Body cut short", "more labels", "more assignees", "Automatic merging is on"])
    expect(content()).toContain(text);
  expect(content()).not.toContain("Mergeability unknown");
  const overviewMarks = marks().length;
  expect(
    within(region()).getAllByRole("button", { name: /Session s|Session not available here/ }),
  ).toHaveLength(10);
  await tab("Activity");
  expect(region().querySelector("img,script,a[href^='javascript:']")).toBeNull();
  for (const text of ["More review threads", "More comments are available", "Outdated", "ghost"])
    expect(content()).toContain(text);
  expect(overviewMarks + marks().length).toBe(19);
  const groups = [...region().querySelectorAll('[role="group"]')].filter(
    (group) => !["More actions", "Status"].includes(group.getAttribute("aria-label")!),
  );
  expect(groups[1]?.getAttribute("aria-label")).toBe("file[U+202E] new line 1");
  expect(groups[0]?.textContent).toContain("Resolved");
  expect(content().match(/Sent from Whaleshark/g)).toHaveLength(1);
  await click(within(region()).getAllByText("Show the whole comment")[0]!);
  expect(content()).toContain("Reply 1 in full");
  await click(within(groups[1] as HTMLElement).getByText("Show the whole comment"));
  expect(expand).toHaveBeenLastCalledWith({ id: "2" });
  expect(content()).not.toContain("Reply 1 in full");
  expect(content()).toContain("still cut short");
  await click(button("Load more comments"));
  expect(more).toHaveBeenCalledExactlyOnceWith({ number: 100, cursor: "50" });
  expect(content()).toContain("Reply 100");
});
test("the requested kind redirects only once and only on the exact diagnostic", async () => {
  const { forge } = setup();
  const pull = vi
    .spyOn(forge, "pullRequest")
    .mockResolvedValueOnce(failed("#99 is an issue.", "not_found"))
    .mockResolvedValueOnce(failed("#100 is an issue.", "not_found"));
  const issue = vi.spyOn(forge, "issue");
  await open();
  expect(content()).toContain("#99 is an issue.");
  await click(button("Try again"));
  expect(issue).toHaveBeenCalledExactlyOnceWith({ number: 100 });
  expect(pull).toHaveBeenCalledTimes(2);
  expect(content()).toContain("#100 is a pull request.");
});
test("a pull request proposal waits for replacement and stays editable without sending", async () => {
  const { forge, send } = setup();
  const prepare = vi.spyOn(forge, "startText");
  await open();
  const draft = draftFor(newSessionKey, "local");
  draft.update({ text: "mine" });
  const start = forgeActions()!.start!;
  await act(async () => {
    start();
    start();
  });
  expect(prepare).toHaveBeenCalledExactlyOnceWith({ kind: "pullRequest", number: 100 });
  expect(draft.read().text).toBe("mine");
  await click(screen.getByText("Replace"));
  const field = newSessionView()!.querySelector("textarea")!;
  expect(field.value).toContain("pull request #100");
  expect(draft.read().from).toEqual({ project: "p1", kind: "pullRequest", number: 100 });
  expect(field.value).toContain("~~~forge-quote");
  fireEvent.change(field, { target: { value: "edited" } });
  expect(field.value).toBe("edited");
  expect(send).not.toHaveBeenCalled();
});
test("the last hundred commits and failed checks, safe links and exact ids across history", async () => {
  const { forge } = setup();
  const data = value(await forge.pullRequest({ number: 100 }));
  const p = data.pullRequest;
  p.commits = Array.from({ length: 101 }, (_, i) => ({
    id: "id" + i + "abcdef",
    headline: "commit " + i + hidden,
    author: i ? { login: "user" + hidden } : null,
    committedAt: i,
  }));
  p.commitsTotal = 115;
  const runId = "9".repeat(40),
    job = "7".repeat(40);
  p.checks = {
    summary: "failed",
    counts: { failed: 1, passed: 2, pending: 0, skipped: 1 },
    truncated: true,
    items: [
      { name: "other" + hidden, state: "passed", url: "https://ci.example/test", run: "wrong" },
      { name: "unsafe", state: "passed", url: "javascript:bad", job: "wrong" },
      { name: "missing", state: "skipped", url: null },
      {
        name: "build" + hidden,
        state: "failed",
        url: "https://ci.example/ignore",
        run: runId,
        job,
      },
    ],
  };
  vi.spyOn(forge, "pullRequest").mockResolvedValue(ok(data));
  const attempt = value(await forge.run({ run: "1001" }));
  attempt.run.id = runId;
  const run = vi.spyOn(forge, "run").mockResolvedValue(ok(attempt));
  const log = vi.spyOn(forge, "log");
  const files = vi.spyOn(forge, "changedFiles");
  await open();
  await tab("Activity");
  expect(content()).toContain("Showing 100 of 115");
  expect(content()).not.toContain("commit 0");
  expect(content().indexOf("commit 1")).toBeLessThan(content().indexOf("commit 100"));
  expect(marks()).toHaveLength(200);
  await tab("Overview");
  expect(marks()).toHaveLength(1);
  await click(button("Passed checks"));
  expect(marks()).toHaveLength(2);
  expect(within(region()).getByRole("tabpanel").textContent).toContain("2 passed1 failed");
  expect(content()).toContain("Showing 4 checks");
  expect(content().indexOf("build")).toBeLessThan(content().indexOf("other"));
  const card = within(region()).getByRole("group", { name: "Status" });
  expect(
    within(card)
      .getAllByRole("button")
      .map((b) => b.textContent),
  ).toEqual(["", "Open log", "Rerun failed", ""]);
  expect(within(card).getByRole("link").getAttribute("href")).toBe("https://ci.example/test");
  expect(run).not.toHaveBeenCalled();
  expect(log).not.toHaveBeenCalled();
  expect(files).not.toHaveBeenCalled();
  await click(button(/Open log of build/));
  expect(run.mock.calls).toEqual([[{ run: runId }], [{ run: runId }], [{ run: runId }]]);
  expect(log).toHaveBeenCalledExactlyOnceWith({ job, from: -200, count: 200 });
  expect(content()).toContain("Job " + job + " is not listed");
  await act(async () => goBack());
  expect(button(/Open log of build/)).toBeTruthy();
  await act(async () => goForward());
  expect(log).toHaveBeenCalledTimes(2);
});
const file = {
  path: "new" + hidden,
  oldPath: "old" + hidden,
  change: "renamed" as const,
  additions: 2,
  deletions: 1,
  binary: false,
};
const page = { items: [file], next: "opaque/==", unreadable: 3, filesCapped: false };
test("changed files restart once, count skipped records and hold only the selected path", async () => {
  const { forge } = setup();
  const pages = vi
    .spyOn(forge, "changedFiles")
    .mockResolvedValueOnce(ok({ ...page, items: [{ ...file, path: "gone" }] }))
    .mockResolvedValueOnce(failed("stale", "invalid_params"))
    .mockResolvedValueOnce(ok(page))
    .mockResolvedValueOnce(
      ok({ ...page, items: [{ ...file, path: "second" }], filesCapped: true, next: null }),
    );
  const held = deferred<Outcome<Reply<"fileDiff">>>();
  const diff = vi
    .spyOn(forge, "fileDiff")
    .mockReturnValueOnce(held.promise)
    .mockResolvedValueOnce(
      ok({
        shown: "binary",
        added: null,
        removed: null,
        diff: { change: "modified", path: "second", binary: true, linesOmitted: 0 },
      }),
    );
  await open();
  expect(pages).not.toHaveBeenCalled();
  await tab("Files");
  expect(pages.mock.calls.map(([v]) => v)).toEqual([
    { number: 100, refresh: true },
    { number: 100, cursor: page.next, refresh: true },
    { number: 100, refresh: true },
    { number: 100, cursor: page.next, refresh: true },
  ]);
  expect(content()).not.toContain("gone");
  expect(content()).toContain("Unreadable files: 6");
  expect(content()).toContain("GitHub lists only the first 3,000 changed files.");
  expect(marks()).toHaveLength(3);
  expect(content()).toMatch(/renamed\s*\+2\s*−1/);
  expect(diff).not.toHaveBeenCalled();
  await click(button("new[U+202E]"));
  expect(diff).toHaveBeenCalledExactlyOnceWith({ number: 100, path: file.path, refresh: true });
  await click(button("second"));
  await act(async () => held.resolve(failed("late")));
  expect(content()).not.toContain("late");
  expect(content()).toContain("Binary file");
  expect(content()).not.toContain("null");
});
test("the second stale cursor stops and 3,000 includes unreadable records", async () => {
  const { forge } = setup();
  const read = vi
    .spyOn(forge, "changedFiles")
    .mockImplementation(async ({ cursor }) =>
      cursor ? failed("stale", "invalid_params") : ok(page),
    );
  await open();
  await tab("Files");
  expect(content()).toContain("stale");
  expect(read).toHaveBeenCalledTimes(4);
  const before = { ...page, items: Array(2995).fill(file) };
  const at = appendFiles(before, { ...page, unreadable: 1 });
  expect(at.next).toBeNull();
  expect(at.items).toHaveLength(2996);
  expect(appendFiles(before, { ...page, unreadable: 0 }).next).toBe(page.next);
  expect(appendFiles(at, page)).toEqual(at);
});
test.each([
  ["too-large", "too large"],
  ["not-utf8", "not UTF-8"],
  ["unavailable", "GitHub does not show this file's changes."],
] as const)("hidden diff %s keeps counts", async (shown, message) => {
  const { forge } = setup();
  vi.spyOn(forge, "fileDiff").mockResolvedValue(
    ok({
      shown,
      added: 33,
      removed: 12,
      diff: { path: "README.md", change: "modified", binary: true, linesOmitted: 0 },
    }),
  );
  await open();
  await tab("Files");
  await click(button("README.md"));
  expect(content()).toContain("+33 −12");
  expect(content()).toContain(message);
});

test("threads attach at exact context, removal, addition and range ends within the first 2,000 lines", async () => {
  const { forge } = setup();
  const data = value(await forge.pullRequest({ number: 101 }));
  const p = data.pullRequest;
  const path = "src/a" + hidden;
  const thread = p.threads[0]!;
  p.threads = (
    [
      ["old", 9],
      ["new", 20],
      ["old", 10],
      ["new", 21],
      ["new", 22],
      ["old", 11],
      ["new", null],
      ["old", 9, true],
      ["old", 9, false, "elsewhere"],
      ["new", 5000],
    ] as const
  ).map(([side, line, outdated = false, file = path], i) => ({
    ...thread,
    id: String(i),
    side,
    line,
    path: file,
    startLine: i === 4 ? 20 : null,
    outdated,
    comments: [{ ...thread.comments[0]!, body: "thread " + i }],
  }));
  vi.spyOn(forge, "pullRequest").mockResolvedValue(ok(data));
  vi.spyOn(forge, "changedFiles").mockResolvedValue(
    ok({ ...page, next: null, items: [{ ...file, path }] }),
  );
  const lines: NonNullable<Reply<"fileDiff">["diff"]["hunks"]>[number]["lines"] = Array.from(
    { length: 6000 },
    (_, i) => ({ kind: "context", text: String(i) }),
  );
  lines[1]!.kind = "removed";
  lines[2]!.kind = "added";
  vi.spyOn(forge, "fileDiff").mockResolvedValue(
    ok({
      shown: true,
      added: 1,
      removed: 1,
      diff: {
        path,
        change: "modified",
        binary: false,
        linesOmitted: 0,
        hunks: [{ oldStart: 9, newStart: 20, lines }],
      },
    }),
  );
  await open("101");
  await tab("Activity");
  expect(
    [...region().querySelectorAll('[role="group"]')].filter(
      (group) => group.getAttribute("aria-label") !== "More actions",
    ),
  ).toHaveLength(10);
  await tab("Files");
  await click(button("src/a[U+202E]"));
  const diff = within(region()).getByRole("region", { name: "Diff of src/a[U+202E]" });
  expect(diff.querySelectorAll("[data-line]")).toHaveLength(2000);
  expect(content()).toContain("4,000 lines not shown");
  const groups = [...diff.querySelectorAll('[role="group"]')];
  expect(groups).toHaveLength(6);
  expect(groups.map((g) => g.querySelector("article")?.textContent?.slice(-8))).toEqual([
    "thread 0",
    "thread 1",
    "thread 2",
    "thread 3",
    "thread 4",
    "thread 5",
  ]);
  expect(groups[4]?.getAttribute("aria-label")).toContain("new line 20–22");
  expect(groups[4]?.textContent).toContain("new line 20–22");
  expect(groups.map((g) => g.previousElementSibling?.getAttribute("data-line"))).toEqual([
    "context",
    null,
    "removed",
    "added",
    "context",
    null,
  ]);
  await tab("Activity");
  expect(content()).toContain("thread 9");
  const unplaced = within(region()).getByText("thread 6").closest('[role="group"]')!;
  expect(unplaced.getAttribute("aria-label")).toBe("src/a[U+202E] new");
  expect(unplaced.textContent).not.toContain("line null");
});
test("refresh preserves detail on rate limiting, guards same-turn commands and invalidates an old head", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
  const { forge } = setup();
  const detail = vi.spyOn(forge, "pullRequest");
  const held = deferred<Outcome<Reply<"fileDiff">>>();
  const diff = vi.spyOn(forge, "fileDiff").mockReturnValueOnce(held.promise);
  await open("101");
  await tab("Files");
  await click(button("README.md"));
  detail.mockResolvedValueOnce(failed("Limited", "forge_rate_limited"));
  const refresh = forgeActions()!.refresh;
  await act(async () => {
    refresh();
    refresh();
  });
  expect(content()).toContain("Limited");
  expect(content()).toContain("README.md");
  await act(() => vi.advanceTimersByTimeAsync(3600000));
  expect(detail.mock.calls.filter(([p]) => p.refresh)).toHaveLength(1);
  const data = value(await createMockForgeSource("p1").pullRequest({ number: 101 }));
  data.pullRequest.headCommit = "b".repeat(40);
  detail.mockResolvedValueOnce(ok(data));
  await click(button("Refresh"));
  await act(async () => held.resolve(failed("stale head")));
  expect(content()).not.toContain("stale head");
  expect(content()).toContain(data.pullRequest.headCommit);
  expect(diff).toHaveBeenCalledTimes(1);
});
test("a run read cannot cross a change of repository or a return to the same history entry", async () => {
  const { forge } = setup();
  const held = deferred<Outcome<Reply<"run">>>();
  const other = value(await forge.run({ run: "1002" }));
  other.repository = { ...other.repository, name: "elsewhere" };
  vi.spyOn(forge, "run").mockReturnValueOnce(held.promise).mockResolvedValueOnce(ok(other));
  await open("101");
  await tab("Overview");
  await click(button(/Open log of Build/));
  await act(async () => {
    goBack();
    goForward();
  });
  expect(currentView(getHistory())).toMatchObject({ item: "1002", tab: "runs" });
  await act(async () => held.resolve(failed("late")));
  expect(content()).not.toContain("late");
  expect(content()).toContain("Could not match");
});

test("a new head invalidates outstanding proposal text", async () => {
  const { forge } = setup();
  const held = deferred<Outcome<Reply<"startText">>>();
  vi.spyOn(forge, "startText").mockReturnValueOnce(held.promise);
  await open("101");
  await workOnThis();
  const next = value(await forge.pullRequest({ number: 101 }));
  next.pullRequest.headCommit = "b".repeat(40);
  vi.spyOn(forge, "pullRequest").mockResolvedValueOnce(ok(next));
  await click(button("Refresh"));
  await act(async () => held.resolve(ok({ text: "old head" })));
  expect(currentView(getHistory()).kind).toBe("forge");
  expect(draftFor(newSessionKey, "local").read().text).toBe("");
});
test("5,000 changed files stop at 3,000 source records and the longest path is used unchanged", async () => {
  const { forge } = setup();
  const path = "😀".repeat(1024);
  const pages = vi.spyOn(forge, "changedFiles").mockImplementation(async ({ cursor }) => {
    const n = Number(cursor ?? 0);
    return ok({
      items: [{ ...file, path: n === 0 ? path : String(n) }],
      unreadable: 99,
      next: n < 49 ? String(n + 1) : null,
      filesCapped: true,
    });
  });
  const diff = vi.spyOn(forge, "fileDiff");
  await open("101");
  await tab("Files");
  expect(pages).toHaveBeenCalledTimes(30);
  expect(content()).toContain("Unreadable files: 2970");
  await click(button(path));
  expect(diff).toHaveBeenCalledExactlyOnceWith({ number: 101, path, refresh: true });
  expect(appendFiles(undefined, { ...page, items: [], unreadable: 0 }).next).toBeNull();
});
test("files and checks have empty states and a same-file refusal keeps the diff", async () => {
  const { forge } = setup();
  const data = value(await forge.pullRequest({ number: 101 }));
  const p = data.pullRequest;
  p.checks.items = [];
  p.commits = [];
  p.commitsTotal = 0;
  p.threads = [];
  vi.spyOn(forge, "pullRequest").mockResolvedValue(ok(data));
  vi.spyOn(forge, "changedFiles").mockResolvedValueOnce(
    ok({ items: [], unreadable: 0, next: null, filesCapped: false }),
  );
  await open("101");
  expect(content()).not.toContain("No review threads");
  await tab("Overview");
  expect(content()).not.toContain("No checks");
  await tab("Activity");
  expect(content()).not.toContain("No commits");
  await tab("Files");
  expect(content()).toContain("No readable files");
  await click(button("Refresh"));
  await click(button("README.md"));
  vi.spyOn(forge, "fileDiff").mockResolvedValueOnce(failed("Limited", "forge_rate_limited"));
  await click(button("README.md"));
  expect(content()).toContain("Welcome");
  expect(content()).toContain("Limited");
});
test("checks stop at 100, showing the actual truncated count", async () => {
  const { forge } = setup();
  const data = value(await forge.pullRequest({ number: 101 }));
  data.pullRequest.checks.items = Array.from({ length: 101 }, (_, i) => ({
    name: "check-" + i,
    state: "passed",
    url: null,
  }));
  data.pullRequest.checks.truncated = true;
  vi.spyOn(forge, "pullRequest").mockResolvedValue(ok(data));
  await open("101");
  await tab("Overview");
  expect(content()).toContain("Showing 100 checks");
  await click(button("Passed checks"));
  expect(content()).toContain("check-99");
  expect(content()).not.toContain("check-100");
});

test.each(["files", "diff", "comments", "comment", "proposal"] as const)(
  "a remote change during %s discards the dependent reply",
  async (kind) => {
    const { forge, send } = setup();
    const original = value(await forge.pullRequest({ number: 100 }));
    let changed = false;
    vi.spyOn(forge, "pullRequest").mockImplementation(async () =>
      ok(
        changed ? { ...original, repository: { ...original.repository, name: "other" } } : original,
      ),
    );
    await open();
    await tab("Activity");
    const swap = () => {
      changed = true;
    };
    if (kind === "files") {
      vi.spyOn(forge, "changedFiles").mockImplementationOnce(async () => {
        swap();
        return ok({ ...page, next: null });
      });
      await tab("Files");
      expect(content()).not.toContain(file.path);
    } else if (kind === "diff") {
      await tab("Files");
      const diff = await forge.fileDiff({ number: 100, path: "README.md" });
      vi.spyOn(forge, "fileDiff").mockImplementationOnce(async () => {
        swap();
        return diff;
      });
      await click(button("README.md"));
      expect(content()).not.toContain("Welcome");
    } else if (kind === "proposal") {
      vi.spyOn(forge, "startText").mockImplementationOnce(async () => {
        swap();
        return ok({ text: "wrong proposal" });
      });
      await workOnThis();
      expect(draftFor(newSessionKey, "local").read().text).toBe("");
      expect(send).not.toHaveBeenCalled();
    } else if (kind === "comments") {
      const more = await forge.comments({ number: 100, cursor: "50" });
      vi.spyOn(forge, "comments").mockImplementationOnce(async () => {
        swap();
        return more;
      });
      await click(button("Load more comments"));
      expect(content()).not.toContain("Reply 100");
    } else {
      const whole = await forge.comment({ id: "1" });
      vi.spyOn(forge, "comment").mockImplementationOnce(async () => {
        swap();
        return whole;
      });
      await click(within(region()).getAllByText("Show the whole comment")[0]!);
      expect(content()).not.toContain("Reply 1 in full");
    }
    expect(content()).toContain("repository or item changed");
  },
);
test.each(["repository", "number", "head"] as const)(
  "a changed %s blocks files and session preparation before they start",
  async (field) => {
    const { forge } = setup();
    await open("101");
    const next = value(await forge.pullRequest({ number: 101 }));
    if (field === "repository") next.repository.name = "other";
    if (field === "number") next.pullRequest.number = 102;
    if (field === "head") next.pullRequest.headCommit = "changed";
    vi.spyOn(forge, "pullRequest").mockResolvedValue(ok(next));
    const files = vi.spyOn(forge, "changedFiles"),
      start = vi.spyOn(forge, "startText");
    await tab("Files");
    await workOnThis();
    expect(files).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
    expect(content()).toContain("repository or item changed");
  },
);
test("refresh bypasses every file page and retains the last list and diff on refusal", async () => {
  const { forge } = setup();
  const pages = vi.spyOn(forge, "changedFiles");
  await open("101");
  await tab("Files");
  await click(button("README.md"));
  pages
    .mockResolvedValueOnce(ok(page))
    .mockResolvedValueOnce(failed("Slow down", "forge_rate_limited"));
  await click(button("Refresh"));
  expect(pages.mock.calls.slice(-2)).toEqual([
    [{ number: 101, refresh: true }],
    [{ number: 101, cursor: page.next, refresh: true }],
  ]);
  expect(content()).toContain("Slow down");
  expect(content()).toContain("Welcome");
  expect(button("README.md")).toBeTruthy();
});
test("rate limiting the first refreshed page keeps the selected diff", async () => {
  const { forge } = setup();
  await open("101");
  await tab("Files");
  await click(button("README.md"));
  vi.spyOn(forge, "changedFiles").mockResolvedValueOnce(failed("Slow down", "forge_rate_limited"));
  await click(button("Refresh"));
  expect(content()).toContain("Slow down");
  expect(content()).toContain("Welcome");
  expect(button("README.md")).toBeTruthy();
});
test("refused expansion restores the last whole comment and a refused page does not restart", async () => {
  const { forge } = setup();
  await open();
  await tab("Activity");
  const expand = () => within(region()).getAllByText("Show the whole comment")[0]!;
  await click(expand());
  vi.spyOn(forge, "comment").mockResolvedValueOnce(failed("Wait", "forge_rate_limited"));
  await click(expand());
  expect(content()).toContain("Reply 1 in full");
  expect(content()).toContain("Wait");
  vi.spyOn(forge, "comments").mockResolvedValueOnce(failed("Refused", "forge_failed"));
  await click(button("Load more comments"));
  expect(content()).toContain("Refused");
  expect(content()).toContain("Reply 1 in full");
});
test("only a diff of the selected path can be shown and duplicate opens do not issue reads", async () => {
  const { forge } = setup();
  await open("101");
  await tab("Files");
  const wrong = value(await forge.fileDiff({ number: 101, path: "README.md" }));
  wrong.diff.path = "elsewhere";
  const held = deferred<Outcome<Reply<"fileDiff">>>();
  const read = vi.spyOn(forge, "fileDiff").mockReturnValueOnce(held.promise);
  await click(button("README.md"));
  await click(button("README.md"));
  expect(read).toHaveBeenCalledTimes(1);
  expect(within(region()).getByRole("heading", { name: "README.md" })).toBeTruthy();
  await act(async () => held.resolve(ok(wrong)));
  expect(content()).not.toContain("Welcome");
});
test.each(["run", "code"] as const)(
  "wrong-kind redirects exclude a mismatched %s",
  async (mode) => {
    const { forge } = setup();
    const issue = vi.spyOn(forge, "issue"),
      pull = vi.spyOn(forge, "pullRequest");
    if (mode === "run") {
      vi.spyOn(forge, "run").mockResolvedValueOnce(failed("#1001 is a pull request.", "not_found"));
      await open("1001", "runs");
      expect(pull).not.toHaveBeenCalled();
    } else {
      pull.mockResolvedValueOnce(failed("#100 is an issue.", "forge_failed"));
      await open();
    }
    expect(issue).not.toHaveBeenCalled();
    expect(content()).toContain(" is a");
  },
);
test.each(["repository", "number", "run"] as const)(
  "detail rejects a different %s on refresh",
  async (mode) => {
    const { forge } = setup();
    if (mode === "run") {
      await open("1001", "runs");
      vi.spyOn(forge, "run").mockResolvedValueOnce(await forge.run({ run: "1002" }));
    } else {
      await open("101");
      const other = value(await forge.pullRequest({ number: 101 }));
      if (mode === "number") other.pullRequest.number = 102;
      else other.repository.name = "moved";
      vi.spyOn(forge, "pullRequest").mockResolvedValueOnce(ok(other));
    }
    await click(button("Refresh"));
    expect(content()).toContain("Could not match");
    expect(content()).not.toContain("Work on this");
  },
);
test("a head change closes a proposal confirmation and releases its guard", async () => {
  const { forge } = setup();
  await open("101");
  draftFor(newSessionKey, "local").update({ text: "mine" });
  await workOnThis();
  expect(screen.getByRole("dialog")).toBeTruthy();
  const next = value(await forge.pullRequest({ number: 101 }));
  next.pullRequest.headCommit = "changed";
  vi.spyOn(forge, "pullRequest").mockResolvedValue(ok(next));
  await act(async () => forgeActions()!.refresh());
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(forgeActions()?.start).toBeTypeOf("function");
});
test("an invalid first page never restarts and a stale continuation cancels its diff and selection", async () => {
  const { forge } = setup();
  const more = deferred<Outcome<Reply<"changedFiles">>>(),
    replacement = deferred<Outcome<Reply<"changedFiles">>>(),
    diff = deferred<Outcome<Reply<"fileDiff">>>();
  const pages = vi
    .spyOn(forge, "changedFiles")
    .mockResolvedValueOnce(failed("First", "invalid_params"))
    .mockResolvedValueOnce(ok(page))
    .mockReturnValueOnce(more.promise)
    .mockReturnValueOnce(replacement.promise);
  vi.spyOn(forge, "fileDiff").mockReturnValueOnce(diff.promise);
  await open("101");
  await tab("Files");
  expect(pages).toHaveBeenCalledTimes(1);
  await click(button("Try again"));
  await click(button("new[U+202E]"));
  await act(async () => more.resolve(failed("stale", "invalid_params")));
  expect(content()).not.toContain(file.path);
  await act(async () => diff.resolve(failed("late diff")));
  expect(content()).not.toContain("late diff");
  await act(async () => replacement.resolve(ok({ ...page, items: [], next: null })));
  expect(content()).toContain("No readable files");
});
test("opening another file clears the old diff, and an expired cursor clears a loaded selection", async () => {
  const { forge } = setup();
  const more = deferred<Outcome<Reply<"changedFiles">>>();
  const files = value(await forge.changedFiles({ number: 101 }));
  const diff = value(await forge.fileDiff({ number: 101, path: "README.md" }));
  vi.spyOn(forge, "changedFiles")
    .mockResolvedValueOnce(ok({ ...page, items: [...files.items, file] }))
    .mockReturnValueOnce(more.promise);
  const read = vi.spyOn(forge, "fileDiff");
  await open("101");
  await tab("Files");
  await click(button("README.md"));
  expect(content()).toContain("Welcome");
  await click(button("new[U+202E]"));
  expect(content()).not.toContain("Welcome");
  await click(button("README.md"));
  expect(content()).toContain("Welcome");
  await act(async () => more.resolve(failed("stale", "invalid_params")));
  expect(content()).not.toContain("Welcome");
  expect(within(region()).queryByRole("heading", { name: "README.md" })).toBeNull();
  await click(button("Refresh"));
  read.mockResolvedValueOnce(ok(diff));
  await click(button("README.md"));
  expect(read).toHaveBeenLastCalledWith({ number: 101, path: "README.md", refresh: true });
});
test("a changed head clears the preparation warning", async () => {
  const { forge } = setup();
  await open("101");
  draftFor(newSessionKey, "local").update({ taking: "edit" });
  await workOnThis();
  expect(content()).toContain("Finish editing");
  const changed = value(await forge.pullRequest({ number: 101 }));
  changed.pullRequest.headCommit = "different";
  vi.spyOn(forge, "pullRequest").mockResolvedValueOnce(ok(changed));
  await click(button("Refresh"));
  expect(content()).not.toContain("Finish editing");
});
test("a repository mismatch stays pinned across a second refresh", async () => {
  const { forge } = setup();
  await open("101");
  const data = await createMockForgeSource("other").pullRequest({ number: 101 });
  vi.spyOn(forge, "pullRequest").mockResolvedValue(data);
  await click(button("Refresh"));
  await click(button("Refresh"));
  expect(content()).toContain("Could not match");
  expect(content()).not.toContain("Work on this");
});
test("a completed file refresh clears a selection removed during the traversal", async () => {
  const { forge } = setup();
  await open("101");
  await tab("Files");
  const held = deferred<Outcome<Reply<"changedFiles">>>();
  vi.spyOn(forge, "changedFiles").mockReturnValueOnce(held.promise);
  await click(button("Refresh"));
  await click(button("README.md"));
  expect(content()).toContain("Welcome");
  await act(async () => held.resolve(ok({ ...page, next: null })));
  expect(content()).not.toContain("Welcome");
  expect(content()).toContain(file.path);
});
test("the header offers the next step, Work on this and the rest under More actions", async () => {
  setup();
  await open();
  expect(screen.getByRole("navigation", { name: "Path" }).textContent).toBe("Forge/p1/#100");
  const more = within(region()).getByRole("button", { name: "More actions" });
  const menu = document.getElementById(more.getAttribute("aria-controls")!)!;
  expect(more.getAttribute("aria-expanded")).toBe("false");
  const review = within(region()).getByRole("button", { name: "Review" });
  expect(menu.contains(review)).toBe(false);
  expect(within(region()).getByRole("button", { name: /Work on this/ })).toBeTruthy();
  expect(within(menu).queryByRole("button", { name: "Comment" })).toBeNull();
  await click(more);
  expect(more.getAttribute("aria-expanded")).toBe("true");
  expect(within(menu).getByRole("button", { name: "Comment" })).toBeTruthy();
  expect(within(menu).getByRole("button", { name: "Refresh" })).toBeTruthy();
  fireEvent.keyDown(within(menu).getByRole("button", { name: "Refresh" }), { key: "Escape" });
  expect(more.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(more);
  const items = () =>
    [...menu.querySelectorAll<HTMLElement>("button,a[href]")].filter(
      (item) => !item.closest("[hidden]"),
    );
  act(() => {
    fireEvent.keyDown(more, { key: "ArrowDown" });
  });
  expect(more.getAttribute("aria-expanded")).toBe("true");
  expect(document.activeElement).toBe(items()[0]);
  fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
  expect(document.activeElement).toBe(items()[1]);
  fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
  fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
  expect(document.activeElement).toBe(items().at(-1));
  fireEvent.keyDown(document.activeElement!, { key: "Home" });
  expect(document.activeElement).toBe(items()[0]);
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(document.activeElement).toBe(more);
  act(() => {
    fireEvent.keyDown(more, { key: "ArrowUp" });
  });
  expect(document.activeElement).toBe(items().at(-1));
});
test("the details column lists the sessions on an item and what it closes, opening each in Forge", async () => {
  const { forge } = setup();
  const data = value(await forge.pullRequest({ number: 100 }));
  data.pullRequest.sessions = ["s"];
  Object.assign(data.pullRequest, {
    closesIssues: [{ number: 1, title: "Fix the layout", state: "open" }],
    closesIssuesMore: true,
  });
  vi.spyOn(forge, "pullRequest").mockResolvedValue(ok(data));
  await open();
  const sessions = within(region()).getByRole("region", { name: "Sessions on this" });
  expect(within(sessions).getAllByRole("button")).toHaveLength(1);
  expect(within(sessions).getByRole("button").textContent).toContain("s on ");
  const issues = within(region()).getByRole("region", { name: "Issues" });
  expect(issues.textContent).toContain("There are more.");
  await click(within(issues).getByRole("button", { name: /#1/ }));
  expect(currentView(getHistory())).toMatchObject({ tab: "issues", item: "1" });
});
test("an issue without sessions or closing pull requests shows neither heading", async () => {
  setup();
  await act(async () =>
    showView({ kind: "forge", project: "p1", machine: "local", tab: "issues", item: "2" }),
  );
  expect(within(region()).queryByRole("region", { name: "Sessions on this" })).toBeNull();
  expect(within(region()).queryByRole("region", { name: "Pull requests" })).toBeNull();
});
test.each([true, false])(
  "a failed check shows the end of its log only when the server gives it (%s)",
  async (given) => {
    const { forge } = setup();
    const data = value(await forge.pullRequest({ number: 100 }));
    const job = value(await forge.run({ run: "1001" })).run.jobs[0]!.id;
    data.pullRequest.checks = {
      summary: "failed",
      counts: { failed: 1, passed: 0, pending: 0, skipped: 0 },
      truncated: false,
      items: [{ name: "build", state: "failed", url: null, run: "1001", job }],
    };
    vi.spyOn(forge, "pullRequest").mockResolvedValue(ok(data));
    const end = vi.spyOn(forge, "logEnd");
    if (!given) end.mockResolvedValue(failed("No such method", "unknown_method"));
    await open();
    expect(end).toHaveBeenCalledExactlyOnceWith({ job });
    const excerpt = within(region()).queryByLabelText("End of the log");
    if (given) expect(excerpt?.textContent).toContain("Error: the build failed");
    else expect(excerpt).toBeNull();
  },
);
test("a log excerpt follows its job when the failed checks change, and passed checks have a fixed toggle", async () => {
  const { forge } = setup();
  const data = value(await forge.pullRequest({ number: 100 }));
  const jobs = value(await forge.run({ run: "1001" })).run.jobs.map((j) => j.id);
  const failedCheck = (name: string, job: string) =>
    ({ name, state: "failed", url: null, run: "1001", job }) as const;
  const checksOf = (items: ReturnType<typeof failedCheck>[]) => ({
    summary: "failed" as const,
    counts: { failed: items.length, passed: 1, pending: 0, skipped: 0 },
    truncated: false,
    items: [...items, { name: "lint", state: "passed" as const, url: null }],
  });
  data.pullRequest.checks = checksOf([failedCheck("build", jobs[0]!)]);
  const read = vi.spyOn(forge, "pullRequest").mockResolvedValue(ok(data));
  const held = deferred<Awaited<ReturnType<typeof forge.logEnd>>>();
  const end = vi.spyOn(forge, "logEnd");
  await open();
  expect(within(region()).getByLabelText("End of the log")).toBeTruthy();
  end.mockReturnValueOnce(held.promise);
  read.mockResolvedValue(
    ok({
      ...data,
      pullRequest: { ...data.pullRequest, checks: checksOf([failedCheck("test", "other")]) },
    }),
  );
  await act(async () => {
    fireEvent.keyDown(region(), { key: "F5" });
  });
  expect(end).toHaveBeenLastCalledWith({ job: "other" });
  expect(within(region()).queryByLabelText("End of the log")).toBeNull();
  const toggle = within(region()).getByRole("button", { name: "Passed checks" });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  await click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(within(region()).getByRole("button", { name: "Passed checks" })).toBe(toggle);
});
test("Merge is the filled step only when nothing failed or asked for changes", async () => {
  setup();
  await open("102");
  expect(within(region()).getByRole("button", { name: "Merge" }).className).toContain(
    "bg-btn-primary",
  );
  await act(async () => showView({ ...currentView(getHistory()), item: "101" } as never));
  expect(actionButton(region(), "Merge").className).not.toContain("bg-btn-primary");
});
test("the review row names who asked for changes from each reviewer's latest review", async () => {
  const { forge } = setup();
  const data = value(await forge.pullRequest({ number: 100 }));
  const review = (
    login: string,
    state: "approved" | "changes-requested" | "commented",
    at: number,
  ) => ({
    author: { login, avatarUrl: null },
    state,
    body: "",
    submittedAt: at,
  });
  data.pullRequest.review = "changes-requested";
  data.pullRequest.reviews = [
    review("ana", "changes-requested", 1),
    review("ana", "commented", 2),
    review("bo", "changes-requested", 1),
    review("bo", "approved", 3),
  ];
  vi.spyOn(forge, "pullRequest").mockResolvedValue(ok(data));
  await open();
  const status = within(region()).getByRole("group", { name: "Status" });
  expect(status.textContent).toContain("Changes asked for by ana. Approved by bo");
  expect(status.textContent).not.toContain("No one has approved yet");
});
test("sub-issues are rows with their state, and Add sub-issue sits on the heading", async () => {
  setup();
  await act(async () =>
    showView({ kind: "forge", project: "p1", machine: "local", tab: "issues", item: "1" }),
  );
  const subIssues = await within(region()).findByRole("region", { name: "Sub-issues" });
  const heading = within(subIssues).getByRole("heading", { name: /Sub-issues/ });
  expect(within(heading).getByRole("button", { name: "Add sub-issue" })).toBeTruthy();
  const rows = within(subIssues).getAllByRole("button", { name: /^#\d+ .*, (open|closed)$/ });
  expect(rows.map((row) => row.textContent!.split(" ")[0])).toEqual(["#2", "#7"]);
});
test("a run shows its short commit, relative times with the exact ones on hover and job durations", async () => {
  setup();
  await open("1001", "runs");
  expect(screen.getByRole("navigation", { name: "Path" }).textContent).toBe("Forge/p1/#1");
  const line = within(region()).getByText(/^Attempt /).parentElement!;
  expect(line.querySelector("code")?.textContent).toHaveLength(7);
  expect(within(line).getByRole("button", { name: "Copy commit" })).toBeTruthy();
  expect(
    within(line)
      .getByText(/^Updated /)
      .getAttribute("title"),
  ).toMatch(/\d{4}/);
  const job = region().querySelector<HTMLElement>("li[data-job]")!;
  expect(job.textContent).toMatch(/\d+m \d{2}s|\d+s/);
  expect(job.querySelector("details, summary")).toBeNull();
});
test("the Activity count covers its comments, reviews and review threads, and diff line numbers are plain numbers", async () => {
  const { forge } = setup();
  const { pullRequest: p } = value(await forge.pullRequest({ number: 101 }));
  await open("101");
  const tab = within(region()).getByRole("tab", { name: /Activity/ });
  expect(tab.textContent).toBe("Activity" + (p.comments + p.reviews.length + p.threads.length));
  await click(within(region()).getByRole("tab", { name: /Files/ }));
  await click(button("README.md"));
  expect(button("Select new line 1").textContent).toBe("1");
});
test("with failed checks the merge line says it can be merged, in neutral words, and why to wait", async () => {
  setup();
  await open("101");
  const status = within(region()).getByRole("group", { name: "Status" });
  expect(status.textContent).toContain("Can be merged");
  expect(status.textContent).toContain("Checks failed. Changes asked for");
  expect(status.textContent).not.toContain("Ready to merge");
});
test("the sample lists the sessions linked to any pull request under Sessions on this", async () => {
  const source = createMockSource(
    {
      projects: [project("p1")],
      sessions: [
        session("first"),
        session("linked", {
          title: "Linked",
          pullRequest: { number: 101, state: "open", checks: "failed", failed: 1, pending: 0 },
        }),
      ],
    },
    { forgeLinksByNumber: true },
  );
  renderApp({ source });
  await open("101");
  const sessions = await within(region()).findByRole("region", { name: "Sessions on this" });
  expect(sessions.textContent).toContain("Linked");
});
test("a merged pull request offers no Review, lists no waiting reviewers and counts one check in words", async () => {
  setup();
  await open("104");
  expect(within(region()).queryByRole("button", { name: "Review", hidden: true })).toBeNull();
  expect(within(region()).getByRole("region", { name: "Reviewers" }).textContent).not.toContain(
    "Waiting",
  );
  expect(within(region()).getByRole("group", { name: "Status" }).textContent).toContain(
    "1 check passed",
  );
});
