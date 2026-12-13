import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vite-plus/test";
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
const button = (name: string | RegExp) => within(region()).getByRole("button", { name });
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
  for (const text of [
    "Body cut short",
    "more labels",
    "more assignees",
    "Mergeability unknown",
    "Automatic merging on",
    "More review threads",
    "More comments are available",
    "Outdated",
    "ghost",
  ])
    expect(content()).toContain(text);
  expect(marks()).toHaveLength(14);
  expect(within(region()).getAllByRole("button", { name: /Linked to a session/ })).toHaveLength(10);
  const groups = region().querySelectorAll('[role="group"]');
  expect(groups[0]?.getAttribute("aria-label")).toBe("file[U+202E] new line 1");
  expect(groups[1]?.textContent).toContain("Resolved");
  expect(content().match(/Sent from Whaleshark/g)).toHaveLength(1);
  await click(within(region()).getAllByText("Show the whole comment")[0]!);
  expect(content()).toContain("Reply 1 in full");
  await click(within(groups[0] as HTMLElement).getByText("Show the whole comment"));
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
  await tab("Commits");
  expect(content()).toContain("Showing 100 of 115");
  expect(content()).not.toContain("commit 0");
  expect(content().indexOf("commit 1")).toBeLessThan(content().indexOf("commit 100"));
  expect(marks()).toHaveLength(200);
  await tab("Checks");
  expect(marks()).toHaveLength(2);
  expect(content()).toContain("Showing 4 checks");
  expect(content().indexOf("build")).toBeLessThan(content().indexOf("other"));
  const panel = within(region()).getByRole("tabpanel");
  expect(within(panel).getAllByRole("button")).toHaveLength(1);
  expect(within(panel).getByRole("link").getAttribute("href")).toBe("https://ci.example/test");
  expect(run).not.toHaveBeenCalled();
  expect(log).not.toHaveBeenCalled();
  expect(files).not.toHaveBeenCalled();
  await click(button(/build/));
  expect(run).toHaveBeenCalledExactlyOnceWith({ run: runId });
  expect(log).toHaveBeenCalledExactlyOnceWith({ job, from: -200, count: 200 });
  expect(content()).toContain("not listed");
  await act(async () => goBack());
  expect(button(/build/)).toBeTruthy();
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
  await tab("Files changed");
  expect(pages.mock.calls.map(([v]) => v)).toEqual([
    { number: 100 },
    { number: 100, cursor: page.next },
    { number: 100, refresh: true },
    { number: 100, cursor: page.next },
  ]);
  expect(content()).not.toContain("gone");
  expect(content()).toContain("Unreadable files: 6");
  expect(content()).toContain("GitHub lists only the first 3,000 changed files.");
  expect(marks()).toHaveLength(3);
  expect(diff).not.toHaveBeenCalled();
  await click(button("new[U+202E]"));
  expect(diff).toHaveBeenCalledExactlyOnceWith({ number: 100, path: file.path });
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
  await tab("Files changed");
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
  await tab("Files changed");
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
  expect(region().querySelectorAll('[role="group"]')).toHaveLength(10);
  await tab("Files changed");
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
  expect(groups.map((g) => g.previousElementSibling?.getAttribute("data-line"))).toEqual([
    "context",
    null,
    "removed",
    "added",
    "context",
    null,
  ]);
  await tab("Conversation");
  expect(content()).toContain("thread 9");
});
test("refresh preserves detail on rate limiting, guards same-turn commands and invalidates an old head", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
  const { forge } = setup();
  const detail = vi.spyOn(forge, "pullRequest");
  const held = deferred<Outcome<Reply<"fileDiff">>>();
  const diff = vi.spyOn(forge, "fileDiff").mockReturnValueOnce(held.promise);
  await open("101");
  await tab("Files changed");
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
  expect(detail).toHaveBeenCalledTimes(2);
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
  await tab("Checks");
  await click(button(/Build/));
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
  await click(button("Start session"));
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
  await tab("Files changed");
  expect(pages).toHaveBeenCalledTimes(30);
  expect(content()).toContain("Unreadable files: 2970");
  await click(button(path));
  expect(diff).toHaveBeenCalledExactlyOnceWith({ number: 101, path });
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
  expect(content()).toContain("No review threads");
  await tab("Checks");
  expect(content()).toContain("No checks");
  await tab("Commits");
  expect(content()).toContain("No commits");
  await tab("Files changed");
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
  await tab("Checks");
  expect(content()).toContain("Showing 100 checks");
  expect(content()).toContain("check-99");
  expect(content()).not.toContain("check-100");
});
