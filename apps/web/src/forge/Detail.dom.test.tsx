import { handledShortcut } from "../test/keys";
import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { useFastClock } from "../test/fast-clock";
import { currentView, getHistory, goBack, goForward, showView } from "../history/history";
import { createMockSource } from "../sessions/mock";
import { failed, ok, type Outcome } from "../sessions";
import { deferred } from "../test/agents";
import { renderApp } from "../test/app";
import { session, project } from "../test/sessions";
import { createMockForgeSource } from "./mock-source";
import type { Reply, RoutedForge } from "./source";
import { showEverythingInForge, actionButton, forgeColumn } from "../test/forge";
import { forgeActions } from "./navigation";
import { extendLog } from "./log-range";

beforeEach(useFastClock);

const pageTitle = () =>
  [...document.querySelector("[data-page-title]")!.parentElement!.children].map(
    (part) => part.textContent,
  );

type ThreadPlace = readonly [
  side: "old" | "new",
  line: number | null,
  outdated?: boolean,
  file?: string,
];

describe("item detail", () => {
  beforeEach(showEverythingInForge);

  afterEach(() => {
    vi.restoreAllMocks();
  });
  function setup() {
    const source = createMockSource({ projects: [project("p1")], sessions: [session("s")] });
    const forge: RoutedForge = createMockForgeSource("p1", "s");
    source.forge = () => forge;
    const send = vi.spyOn(source, "startSession");
    renderApp({ source });
    return { source, forge, send };
  }
  function value<T>(result: Outcome<T>) {
    if (!result.ok) throw Error(result.failure.message);
    return result.value;
  }
  const open = async (item = "100", tab: "issues" | "pullRequests" | "runs" = "pullRequests") =>
    act(async () => {
      showView({ kind: "forge", project: "p1", machine: "local", tab, item });
    });
  const region = () => forgeColumn();
  const content = () => region().textContent!;
  const click = async (el: HTMLElement) =>
    act(async () => {
      fireEvent.click(el);
    });
  const button = (name: string | RegExp) => actionButton(region(), name);
  const tab = (name: string) => click(within(region()).getByRole("tab", { name }));
  const marks = () => region().querySelectorAll("[data-hidden-character]");
  const hidden = "\u202e";
  async function conversation() {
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
    return forge;
  }
  const unsafe = () => region().querySelector("img,script,a[href^='javascript:']");
  const threadGroups = () =>
    [...region().querySelectorAll('[role="group"]')].filter(
      (group) => !["More actions", "Status"].includes(group.getAttribute("aria-label")!),
    );
  test("conversation reveals each field and limits links", async () => {
    await conversation();
    await open();
    expect(unsafe()).toBeNull();
    for (const text of [
      "Body cut short",
      "more labels",
      "more assignees",
      "Automatic merging is on",
    ])
      expect(content()).toContain(text);
    expect(content()).not.toContain("Mergeability unknown");
    const overviewMarks = marks().length;
    expect(
      within(region()).getAllByRole("button", { name: /Session s|Session not available here/ }),
    ).toHaveLength(10);
    await tab("Activity");
    expect(unsafe()).toBeNull();
    for (const text of ["More review threads", "More comments are available", "Outdated", "ghost"])
      expect(content()).toContain(text);
    expect(overviewMarks + marks().length).toBe(19);
    const groups = threadGroups();
    expect(groups[0]?.getAttribute("aria-label")).toBe("file[U+202E] new line 1");
    expect(groups[1]?.textContent).toContain("Resolved");
  });
  test("issue comments keep the item kind when paging and expanding", async () => {
    const { forge } = setup();
    const more = vi.spyOn(forge, "comments");
    const expand = vi.spyOn(forge, "comment");
    await open("1", "issues");
    await tab("Activity");
    await click(within(region()).getAllByText("Show the whole comment")[0]!);
    expect(expand).toHaveBeenCalledWith({ id: "1", kind: "issue" });
    await click(button("Load more comments"));
    expect(more).toHaveBeenCalledWith({ number: 1, cursor: "50", kind: "issue" });
  });
  test("conversation pages and expands a single comment across threads", async () => {
    const forge = await conversation();
    const more = vi.spyOn(forge, "comments");
    const expand = vi.spyOn(forge, "comment");
    await open();
    await tab("Activity");
    expect(content().match(/Sent from Whaleshark/g)).toHaveLength(1);
    await click(within(region()).getAllByText("Show the whole comment")[0]!);
    expect(content()).toContain("Reply 1 in full");
    await click(within(threadGroups()[0] as HTMLElement).getByText("Show the whole comment"));
    expect(expand).toHaveBeenLastCalledWith({ id: "2", kind: "pullRequest" });
    expect(content()).not.toContain("Reply 1 in full");
    expect(content()).toContain("still cut short");
    await click(button("Load more comments"));
    expect(more).toHaveBeenCalledExactlyOnceWith({
      number: 100,
      cursor: "50",
      kind: "pullRequest",
    });
    expect(content()).toContain("Reply 100");
  });
  test("Activity shows the last hundred commits", async () => {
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
    vi.spyOn(forge, "pullRequest").mockResolvedValue(ok(data));
    await open();
    await tab("Activity");
    expect(content()).toContain("Showing 100 of 115");
    expect(content()).not.toContain("commit 0");
    expect(content().indexOf("commit 1")).toBeLessThan(content().indexOf("commit 100"));
    expect(marks()).toHaveLength(200);
  });
  async function failedChecks(held = false) {
    const { forge } = setup();
    const data = value(await forge.pullRequest({ number: 100 }));
    const p = data.pullRequest;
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
          result: held ? "needs-action" : "failed",
          url: "https://ci.example/ignore",
          ...(held ? { approvalRun: runId } : { run: runId, job }),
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
    return { runId, job, run, log, files, forge };
  }
  test("rerunning failed checks identifies the open pull request", async () => {
    const { forge, runId } = await failedChecks();
    const rerun = vi.spyOn(forge, "rerunRun");
    await click(button(/Rerun failed jobs of build/));
    expect(rerun).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ run: runId, failedOnly: true, pullRequest: 100 }),
    );
  });
  test("a held check opens its run without offering fixes or reading a log", async () => {
    const { run, log, runId } = await failedChecks(true);
    expect(content()).toContain("Waits for your yes");
    expect(content()).not.toContain("Fix with an agent");
    expect(content()).not.toContain("Rerun failed");
    await click(button("Open run"));
    expect(run).toHaveBeenCalledWith({ run: runId });
    expect(log).not.toHaveBeenCalled();
  });
  test("checks show the failed ones first, with safe links, and read no log unasked", async () => {
    const { run, log, files } = await failedChecks();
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
    ).toEqual(["Fix with an agent", "", "Open log", "Rerun failed", "", "Merge"]);
    expect(within(card).getByRole("link").getAttribute("href")).toBe("https://ci.example/test");
    expect(run).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
    expect(files).not.toHaveBeenCalled();
  });
  test("a log is opened by its exact ids, also when gone back to", async () => {
    const { runId, job, run, log } = await failedChecks();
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

  test("retargeting clears reviewed paths", async () => {
    const { forge } = setup();
    const data = value(await forge.pullRequest({ number: 100 }));
    await open();
    await tab("Files");
    const tick = () => within(region()).getByRole("checkbox", { name: "Reviewed README.md" });
    await click(tick());
    expect(tick().getAttribute("aria-checked")).toBe("true");
    vi.spyOn(forge, "pullRequest").mockResolvedValue(
      ok({ ...data, pullRequest: { ...data.pullRequest, base: "release" } }),
    );
    await click(button("Refresh"));
    expect(tick().getAttribute("aria-checked")).toBe("false");
  });

  test("retargeting hides the old rows when the replacement fails", async () => {
    const { forge } = setup();
    const data = value(await forge.pullRequest({ number: 100 }));
    await open();
    await tab("Files");
    await click(button("README.md"));
    expect(content()).toContain("Welcome");
    vi.spyOn(forge, "pullRequest").mockResolvedValue(
      ok({ ...data, pullRequest: { ...data.pullRequest, base: "release" } }),
    );
    vi.spyOn(forge, "changedFiles").mockResolvedValueOnce(failed("Cannot read files"));
    await click(button("Refresh"));
    expect(content()).toContain("Cannot read files");
    expect(within(region()).queryByRole("list", { name: "Changed files" })).toBeNull();
  });

  test("refreshing a retargeted pull updates the open patch and clears its line", async () => {
    const { forge } = setup();
    const data = value(await forge.pullRequest({ number: 101 }));
    const patch = value(await forge.fileDiff({ number: 101, path: "README.md" }));
    await open("101");
    await tab("Files");
    await click(button("README.md"));
    expect(content()).toContain("Welcome");
    await click(button("Select new line 1"));
    patch.diff.hunks![0]!.lines[1]!.text = "Release patch";
    vi.spyOn(forge, "fileDiff").mockResolvedValue(ok(patch));
    vi.spyOn(forge, "pullRequest").mockResolvedValue(
      ok({ ...data, pullRequest: { ...data.pullRequest, base: "release" } }),
    );
    await click(button("Refresh"));
    expect(content()).toContain("Release patch");
    expect(content()).not.toContain("Welcome");
    expect(content()).not.toContain("Selected README.md");
  });

  test("changed files restart once, count skipped records and open each file by itself", async () => {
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
    const comparison = {
      repository: { forge: "github", owner: "example", name: "p1" },
      headCommit: "a".repeat(40),
      base: "main",
    };
    expect(pages.mock.calls.map(([v]) => v)).toEqual([
      { number: 100, comparison, refresh: true },
      { number: 100, comparison, cursor: page.next, refresh: true },
      { number: 100, comparison, refresh: true },
      { number: 100, comparison, cursor: page.next, refresh: true },
    ]);
    expect(content()).not.toContain("gone");
    expect(content()).toContain("Unreadable files: 6");
    expect(content()).toContain("GitHub lists only the first 3,000 changed files.");
    expect(marks()).toHaveLength(3);
    expect(content()).toMatch(/renamed\s*\+2\s*−1/);
    expect(diff).not.toHaveBeenCalled();
    await click(button("new[U+202E]"));
    expect(diff).toHaveBeenCalledExactlyOnceWith({
      number: 100,
      comparison,
      path: file.path,
      refresh: true,
    });
    await click(button("second"));
    expect(content()).toContain("Binary file");
    await click(button("new[U+202E]"));
    expect(button("new[U+202E]").getAttribute("aria-expanded")).toBe("false");
    await act(async () => held.resolve(failed("late")));
    expect(content()).not.toContain("late");
    expect(content()).toContain("Binary file");
    expect(content()).not.toContain("null");
  });
  type DiffLine = NonNullable<Reply<"fileDiff">["diff"]["hunks"]>[number]["lines"][number];

  async function openThreads(places: readonly ThreadPlace[], lineCount: number) {
    const { forge } = setup();
    const data = value(await forge.pullRequest({ number: 101 }));
    const p = data.pullRequest;
    const path = "src/a" + hidden;
    const thread = p.threads[0]!;
    p.threads = places.map(([side, line, outdated = false, file = path], i) => ({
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
    const lines = Array.from({ length: lineCount }, (_, i): DiffLine => ({
      kind: "context",
      text: String(i),
    }));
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
  }

  async function openThreadFile() {
    await tab("Files");
    await click(button("src/a[U+202E]"));
    const diff = within(region()).getByRole("region", { name: "Diff of src/a[U+202E]" });
    return { diff, groups: [...diff.querySelectorAll('[role="group"]')] };
  }

  test("threads attach at exact context, removal, addition and range ends", async () => {
    await openThreads(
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
      ],
      6,
    );
    await tab("Activity");
    expect(
      [...region().querySelectorAll('[role="group"]')].filter(
        (group) => group.getAttribute("aria-label") !== "More actions",
      ),
    ).toHaveLength(10);
    const { groups } = await openThreadFile();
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
    expect(
      groups.map((g) => g.parentElement?.previousElementSibling?.getAttribute("data-line")),
    ).toEqual(["context", null, "removed", "added", "context", null]);
    await tab("Activity");
    expect(content()).toContain("thread 9");
    const unplaced = within(region()).getByText("thread 6").closest('[role="group"]')!;
    expect(unplaced.getAttribute("aria-label")).toBe("src/a[U+202E] new");
    expect(unplaced.textContent).not.toContain("line null");
  });
  test("threads attach within the first 2,000 lines, which are all that show", async () => {
    await openThreads(
      [
        ["new", 2018],
        ["new", 2019],
        ["new", 2020],
      ],
      6000,
    );
    const { diff, groups } = await openThreadFile();
    expect(diff.querySelectorAll("[data-line]")).toHaveLength(2000);
    expect(content()).toContain("4,000 lines not shown");
    expect(groups.map((group) => group.querySelector("article")?.textContent?.slice(-8))).toEqual([
      "thread 0",
    ]);
  });
  test("files and checks have empty states and a file GitHub refuses can be tried again", async () => {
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
    vi.spyOn(forge, "fileDiff").mockResolvedValueOnce(failed("Limited", "forge_rate_limited"));
    await click(button("README.md"));
    expect(content()).toContain("Limited");
    await click(button("README.md"));
    await click(button("README.md"));
    expect(content()).not.toContain("Limited");
    expect(content()).toContain("Welcome");
  });
  test("an archived folder keeps the review open and hides Work on this until restore", async () => {
    const { source, send } = setup();
    await open();
    const start = () => within(region()).queryByRole("button", { name: /Work on this/ });
    expect(start()).toBeTruthy();
    act(() => source.put({ projects: [{ ...project("p1"), archived: true }] }));
    expect(start()).toBeNull();
    expect(within(region()).getByRole("button", { name: "Review" })).toBeTruthy();
    act(() => source.put({ projects: [project("p1")] }));
    expect(start()).toBeTruthy();
    expect(send).not.toHaveBeenCalled();
  });
  test("the header offers the next step, Work on this and the rest under More actions", async () => {
    setup();
    await open();
    expect(pageTitle()).toEqual(["Forge"]);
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
  test.each([true, false])(
    "stack preview, cancel, single submission and partial report (supported %s)",
    async (supported) => {
      const { forge } = setup();
      forge.stackMerge = supported;
      const data = value(await forge.pullRequest({ number: 100 }));
      const plan: Reply<"previewStackMerge"> = {
        method: "merge",
        layers: [99, 100, 101].map((number, i) => ({
          number,
          title: "Layer " + number,
          head: ["a", "b", "c"][i]!,
          base: ["main", "a", "b"][i]!,
          headCommit: "b".repeat(40),
          action: i === 2 ? "retarget" : "merge",
        })),
      };
      data.pullRequest.chain = plan.layers.map(({ number, title }) => ({
        number,
        title,
        state: "open",
      }));
      const read = vi.spyOn(forge, "pullRequest").mockResolvedValue(ok(data));
      const preview = vi.spyOn(forge, "previewStackMerge").mockResolvedValue(ok(plan));
      const held = deferred<Outcome<Reply<"mergeStack">>>();
      const send = vi.spyOn(forge, "mergeStack").mockReturnValue(held.promise);
      await open();
      const action = within(region()).queryByRole("button", { name: "Merge stack" });
      if (!supported) {
        expect(action).toBeNull();
        return;
      }
      await click(action!);
      const dialog = () => screen.getByRole("dialog", { name: "Merge stack" });
      expect(dialog().textContent).toContain("Change base from b to main");
      expect(dialog().textContent).toContain("b".repeat(40));
      await click(within(dialog()).getByText("Cancel"));
      expect(send).not.toHaveBeenCalled();
      await click(action!);
      await act(async () => {
        fireEvent.keyDown(within(dialog()).getByText("Cancel"), { key: "Escape" });
      });
      expect(screen.queryByRole("dialog", { name: "Merge stack" })).toBeNull();
      expect(document.activeElement).toBe(action);
      expect(send).not.toHaveBeenCalled();
      await click(action!);
      expect(preview).toHaveBeenCalledTimes(3);
      const confirm = within(dialog()).getByText("Merge 2 pull requests");
      await act(async () => {
        fireEvent.click(confirm);
        fireEvent.click(confirm);
      });
      expect(send).toHaveBeenCalledExactlyOnceWith({
        ...plan,
        number: 100,
        repository: data.repository,
        login: "ada",
      });
      expect(screen.getByRole("dialog").textContent).toContain("Merging");
      await act(async () =>
        held.resolve(
          ok({
            steps: [
              { number: 99, action: "merge", status: "done" },
              { number: 100, action: "retarget", status: "done" },
              { number: 100, action: "merge", status: "uncertain", message: "Reply lost." },
              { number: 101, action: "retarget", status: "skipped" },
            ],
          }),
        ),
      );
      const report = screen.getByRole("dialog", { name: "Stack merge report" });
      for (const words of ["Change base · Completed", "Reply lost.", "Not attempted"])
        expect(report.textContent).toContain(words);
      await click(within(report).getByText("Refresh"));
      expect(screen.getByRole("dialog", { name: "Stack merge report" })).toBe(report);
      expect(read).toHaveBeenCalledWith({ number: 100, refresh: true });
      expect(send).toHaveBeenCalledTimes(1);
    },
  );
  test.each(["merged", "draft"] as const)(
    "a chain opens another pull and only waits for an unmerged base (%s)",
    async (state) => {
      const { forge } = setup();
      const data = value(await forge.pullRequest({ number: 100 }));
      data.pullRequest.chain = [
        { number: 99, title: "Grid", state },
        { number: 100, title: "Layout", state: "open" },
        { number: 101, title: "Colours", state: "draft" },
      ];
      vi.spyOn(forge, "pullRequest").mockResolvedValueOnce(ok(data));
      await open();
      const line = within(region()).getByRole("navigation", { name: "Pull request chain" });
      const buttons = within(line).getAllByRole("button");
      expect(buttons.map((b) => b.textContent)).toEqual([
        `#99 Grid· ${state}`,
        "#100 Layout· open · Here",
        "#101 Colours· draft",
      ]);
      expect(buttons[1]!.getAttribute("aria-current")).toBe("page");
      expect(content().includes("Merge #99 first")).toBe(state === "draft");
      const name =
        state === "merged" ? "Merge" : `Merge into ${data.pullRequest.base} · Waits for #99`;
      expect(within(region()).getByRole("button", { name })).toBeTruthy();
      await click(buttons[2]!);
      expect(currentView(getHistory())).toMatchObject({
        tab: "pullRequests",
        item: "101",
        repository: "example/p1",
      });
      expect(content()).toContain("Update the sidebar 101");
      expect(within(region()).queryByRole("navigation", { name: "Pull request chain" })).toBeNull();
    },
  );
  test("the merge action in the menu names the nearest waiting pull and the full branch", async () => {
    const { forge } = setup();
    const data = value(await forge.pullRequest({ number: 100 }));
    const base = "work/" + "a".repeat(80);
    data.pullRequest.base = base;
    data.pullRequest.mergeable = "blocked";
    data.pullRequest.chain = [
      { number: 98, title: "Grid", state: "open" },
      { number: 99, title: "Layout", state: "draft" },
      { number: 100, title: "Colours", state: "open" },
    ];
    vi.spyOn(forge, "pullRequest").mockResolvedValueOnce(ok(data));
    await open();
    await click(within(region()).getByRole("button", { name: "More actions" }));
    const merge = within(region()).getByRole("button", {
      name: `Merge into ${base} · Waits for #99`,
    });
    expect(within(merge).getByTitle(base).textContent).toBe(base);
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
  test("Activity shows the explanation on a review with no inline comments", async () => {
    const { forge } = setup();
    const data = value(await forge.pullRequest({ number: 101 }));
    const review = {
      author: null,
      state: "changes-requested" as const,
      submittedAt: 1,
      body: "Please cover retries",
      cut: false,
    };
    data.pullRequest.reviews = [review];
    data.pullRequest.threads = [];
    vi.spyOn(forge, "pullRequest").mockResolvedValue(ok(data));
    await open("101");
    await tab("Activity");
    expect(content()).toContain("asked for changes");
    expect(content()).toContain(review.body);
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
    expect(region().querySelector("[data-item-meta]")!.textContent).toMatch(/^p1 #1 · /);
    const fact = (name: string) => within(within(region()).getByRole("region", { name }));
    expect(fact("Commit").getByRole("button", { name: "Copy commit" })).toBeTruthy();
    expect(fact("Commit").getByText(/^[0-9a-f]{7}$/)).toBeTruthy();
    expect(fact("Updated").getByTitle(/\d{4}/)).toBeTruthy();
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
  test("a pull request GitHub would merge is not called ready while your review is asked for", async () => {
    const { forge } = setup();
    const read = forge.pullRequest.bind(forge);
    forge.pullRequest = async (params) => {
      const result = await read(params);
      if (!result.ok) return result;
      const { value: found } = result;
      const pullRequest = {
        ...found.pullRequest,
        mergeable: "clean" as const,
        review: null,
        checks: { ...found.pullRequest.checks, summary: "passed" as const },
        requestedReviewers: [{ login: "ada" }],
      };
      return { ...result, value: { ...found, pullRequest } };
    };
    await open("101");
    const status = within(region()).getByRole("group", { name: "Status" });
    expect(status.textContent).toContain("Can be mergedYour review is asked for");
    expect(status.textContent).not.toContain("Ready to merge");
  });
  test("the line under the title says in words who wants what", async () => {
    const { forge } = setup();
    const data = value(await forge.pullRequest({ number: 100 }));
    const read = vi.spyOn(forge, "pullRequest");
    const said = async (fields: object) => {
      read.mockResolvedValue(
        ok({ ...data, pullRequest: { ...data.pullRequest, head: "topic", ...fields } }),
      );
      await click(button("Refresh"));
      return region().querySelector("[data-item-meta]")!.textContent;
    };
    await open();
    const { base } = data.pullRequest;
    expect(await said({ state: "open", author: { login: "ada" } })).toContain(
      `p1 #100 · You want to merge topic into ${base} · changed `,
    );
    expect(await said({ state: "draft", author: { login: "bo" } })).toContain(
      `p1 #100 · Draft · bo wants to merge topic into ${base}`,
    );
    expect(await said({ state: "merged", author: { login: "bo" } })).toContain(
      `p1 #100 · Merged · topic into ${base}, opened by bo`,
    );
  });
  test.each([false, true])(
    "a rename follows the tick with and without edits (already renamed: %s)",
    async (renamed) => {
      const { forge } = setup();
      const data = value(await forge.pullRequest({ number: 100 }));
      const read = vi.spyOn(forge, "pullRequest").mockResolvedValue(ok(data));
      const page = value(await forge.changedFiles({ number: 100 }));
      const files = vi.spyOn(forge, "changedFiles");
      const file = page.items[0]!;
      function before(path: string, blob: string) {
        return {
          ...file,
          path,
          blob: blob.repeat(40),
          ...(renamed && { change: "renamed" as const, oldPath: "original/" + path }),
        };
      }
      const first = before("first", "d");
      const second = before("second", "e");
      files.mockResolvedValue(ok({ ...page, items: [first, second] }));
      const tick = (name: string) =>
        within(region()).getByRole("checkbox", { name: "Reviewed " + name });
      await open();
      await tab("Files");
      await click(tick("first"));
      await click(tick("second"));
      files.mockResolvedValue(
        ok({
          ...page,
          items: [
            { ...first, change: "renamed", oldPath: first.oldPath ?? first.path, path: "one" },
            {
              ...second,
              change: "renamed",
              oldPath: second.oldPath ?? second.path,
              path: "two",
              blob: "f".repeat(40),
            },
          ],
        }),
      );
      read.mockResolvedValue(
        ok({ ...data, pullRequest: { ...data.pullRequest, headCommit: "b".repeat(40) } }),
      );
      await click(button("Refresh"));
      expect(tick("one").getAttribute("aria-checked")).toBe("true");
      expect(tick("two").getAttribute("aria-checked")).toBe("false");
      expect(content()).toContain("1 of 2 reviewed");
      const diff = vi.spyOn(forge, "fileDiff");
      await click(button("Only what is new"));
      expect(diff).toHaveBeenCalledWith(
        expect.objectContaining({ path: "two", since: data.pullRequest.headCommit }),
      );
      await click(tick("one"));
      expect(tick("one").getAttribute("aria-checked")).toBe("false");
    },
  );

  test("ticks follow the content and compare from the last tick across commits", async () => {
    const { forge } = setup();
    const data = value(await forge.pullRequest({ number: 100 }));
    const read = vi.spyOn(forge, "pullRequest").mockResolvedValue(ok(data));
    const page = value(await forge.changedFiles({ number: 100 }));
    const files = vi.spyOn(forge, "changedFiles");
    const stamp = (id: string) =>
      files.mockResolvedValue(
        ok({ ...page, items: page.items.map((f) => ({ ...f, blob: id.repeat(40) })) }),
      );
    stamp("d");
    const tick = () => within(region()).getByRole("checkbox", { name: "Reviewed README.md" });
    await open();
    await tab("Files");
    await click(tick());
    async function move(id: string) {
      read.mockResolvedValue(
        ok({ ...data, pullRequest: { ...data.pullRequest, headCommit: id.repeat(40) } }),
      );
      await click(button("Refresh"));
    }
    await move("b");
    expect(tick().getAttribute("aria-checked")).toBe("true");
    expect(content()).not.toContain("Changed since you looked");
    stamp("e");
    await move("c");
    expect(tick().getAttribute("aria-checked")).toBe("false");
    expect(content()).toContain("Changed since you looked");
    const whole = value(await forge.fileDiff({ number: 100, path: "README.md" }));
    const recent = structuredClone(whole);
    recent.diff.hunks![0]!.lines[0]!.text = "Earlier greeting";
    const diff = vi.spyOn(forge, "fileDiff").mockResolvedValueOnce(ok(recent));
    await click(button("Only what is new"));
    expect(content()).toContain("Earlier greeting");
    expect(content()).not.toContain("Hello");
    expect(diff).toHaveBeenLastCalledWith(
      expect.objectContaining({ since: data.pullRequest.headCommit, path: "README.md" }),
    );
    await click(button("Whole change"));
    expect(content()).toContain("Hello");
    expect(content()).not.toContain("Earlier greeting");
    expect(diff.mock.calls.at(-1)?.[0].since).toBeUndefined();
    diff.mockResolvedValueOnce(ok({ ...whole, fallback: "history" }));
    await click(button("Only what is new"));
    expect(content()).toContain(
      "Earlier commit no longer in this pull request. Showing the whole change.",
    );
    await click(tick());
    expect(content()).not.toContain("Changed since you looked");
    await click(tick());
    expect(tick().getAttribute("aria-checked")).toBe("false");
  });
  test("a reviewed file is ticked and folded, also after another item, until a new commit", async () => {
    const { forge } = setup();
    const data = value(await forge.pullRequest({ number: 100 }));
    const read = vi.spyOn(forge, "pullRequest").mockResolvedValue(ok(data));
    const tick = () => within(region()).getByRole("checkbox", { name: "Reviewed README.md" });
    await open();
    await tab("Files");
    await click(button("README.md"));
    await click(tick());
    expect(button("README.md").getAttribute("aria-expanded")).toBe("false");
    expect(content()).toContain("1 of ");
    await act(async () => goBack());
    await act(async () => goForward());
    expect(tick().getAttribute("aria-checked")).toBe("true");
    read.mockResolvedValue(
      ok({ ...data, pullRequest: { ...data.pullRequest, headCommit: "c".repeat(40) } }),
    );
    await click(button("Refresh"));
    expect(tick().getAttribute("aria-checked")).toBe("false");
  });
  test("comments, reviews, threads and commits stand in the order they happened", async () => {
    const { forge } = setup();
    const data = value(await forge.pullRequest({ number: 101 }));
    const p = data.pullRequest;
    const comment = p.commentPage.items[0] ?? p.threads[0]!.comments[0]!;
    p.commentPage = {
      items: [
        { ...comment, id: "a", body: "first words", createdAt: 10 },
        { ...comment, id: "b", body: "last words", createdAt: 50 },
      ],
      next: null,
    };
    p.commits = [
      { id: "d".repeat(40), headline: "the commit", author: { login: "bo" }, committedAt: 20 },
    ];
    p.commitsTotal = 1;
    p.reviews = [{ author: { login: "bo" }, state: "approved", submittedAt: 40 }];
    p.threads = [
      { ...p.threads[0]!, comments: [{ ...comment, id: "t", body: "the thread", createdAt: 30 }] },
    ];
    vi.spyOn(forge, "pullRequest").mockResolvedValue(ok(data));
    await open("101");
    await tab("Activity");
    const order = ["first words", "the commit", "the thread", "approved", "last words"];
    const places = order.map((text) => content().indexOf(text));
    expect(places).not.toContain(-1);
    expect(places).toEqual(places.toSorted((a, b) => a - b));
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
});

describe("run log", () => {
  beforeEach(showEverythingInForge);

  afterEach(() => {
    vi.restoreAllMocks();
  });
  function setup() {
    const source = createMockSource({ projects: [project("p1")], sessions: [session("s")] });
    const forge = createMockForgeSource("p1", "s");
    source.forge = () => forge;
    renderApp({ source });
    return {
      forge,
      run: vi.spyOn(forge, "run"),
      log: vi.spyOn(forge, "log"),
      search: vi.spyOn(forge, "logSearch"),
    };
  }
  const open = async () =>
    act(async () => {
      showView({ kind: "forge", project: "p1", machine: "local", tab: "runs", item: "1001" });
    });
  const region = () => forgeColumn();
  const content = () => region().textContent!;
  const click = async (name: string) =>
    act(async () => {
      fireEvent.click(actionButton(region(), name));
    });
  const input = () => within(region()).getByLabelText("Search the log");
  const change = (value: string) => fireEvent.change(input(), { target: { value } });
  const enter = async (shiftKey = false) =>
    act(async () => {
      fireEvent.keyDown(document.activeElement!, { key: "Enter", shiftKey });
    });
  const page = (first: number, count: number, total = 50000) => ({
    lines: Array.from({ length: count }, (_, i) => ({
      line: first + i,
      text: "L" + (first + i),
      time: 1,
      cut: false,
    })),
    dropped: 77,
    total,
    complete: false,
    more: first + count <= total,
  });
  test("unfinished runs, jobs in source order, exact omissions, hidden fields, no polling or speculative logs", async () => {
    const { forge, run, log, search } = setup();
    const sample = await createMockForgeSource("p1").run({ run: "1001" });
    if (!sample.ok) throw Error();
    const r = sample.value.run;
    const mark = "\u202e";
    Object.assign(r, {
      workflow: "workflow" + mark,
      title: "title" + mark,
      branch: "branch" + mark,
      headCommit: "head" + mark,
      event: "event" + mark,
      actor: { login: "who" + mark },
      status: "running",
      result: null,
      jobsMore: 4,
    });
    const j = r.jobs[0]!;
    j.url = "javascript:bad";
    r.jobs.push({
      ...j,
      id: "2",
      name: "Failed" + mark,
      result: "failed",
      stepsMore: 3,
      steps: [{ ...j.steps[0]!, name: "Step" + mark }],
      url: "https://example.com/job",
    });
    run.mockResolvedValue(sample);
    await open();
    expect(region().querySelectorAll("[data-hidden-character]")).toHaveLength(8);
    expect(content()).toContain("4 more jobs omitted");
    expect(content()).toContain("3 more steps omitted");
    expect(content()).toContain("Running");
    expect(content().indexOf("Build")).toBeLessThan(content().indexOf("Failed"));
    for (const job of region().querySelectorAll<HTMLElement>("li[data-job]")) {
      const failed = !!job.querySelector(':scope > div [aria-label="failed"]');
      expect(!!job.querySelector("[data-steps]")).toBe(failed);
    }
    expect(
      within(region()).getByRole("link", { name: "Open job on GitHub" }).getAttribute("href"),
    ).toBe("https://example.com/job");
    await act(() => vi.advanceTimersByTimeAsync(3600000));
    expect(run).toHaveBeenCalledTimes(1);
    expect(log).not.toHaveBeenCalled();
    const pending = deferred<Outcome<Reply<"log">>>();
    log.mockReturnValueOnce(pending.promise);
    await click("Open log of Failed[U+202E]");
    expect(screen.getByRole("region", { name: "Log of Failed[U+202E]" })).toBeTruthy();
    expect(
      screen
        .getByRole("region", { name: "Log of Failed[U+202E]" })
        .querySelector("h3 [data-hidden-character]"),
    ).toBeTruthy();
    await click("Open log of Build");
    await act(async () => pending.resolve(failed("late job")));
    expect(content()).not.toContain("late job");
    expect(content()).toContain("Lines 49801–50000");
    await act(() => vi.advanceTimersByTimeAsync(3600000));
    expect(log).toHaveBeenCalledTimes(2);
    expect(search).not.toHaveBeenCalled();
    const next = await createMockForgeSource("p1").run({ run: "1001" });
    if (!next.ok) throw Error();
    next.value.run.attempt = 2;
    run.mockResolvedValue(next);
    await click("Refresh");
    expect(forge.log).toHaveBeenLastCalledWith({
      job: "51",
      from: -200,
      count: 200,
      refresh: true,
    });
    expect(content()).toContain("try 2");
  });
  test("short tail, lost and cut lines, a contiguous earlier range, later pages and plain text copy", async () => {
    const { log } = setup();
    const tail = page(1003, 2);
    tail.lines[1]!.text = "end\u202e";
    tail.lines[1]!.cut = true;
    log
      .mockResolvedValueOnce(ok(tail))
      .mockResolvedValueOnce(ok(page(3, 200)))
      .mockResolvedValueOnce(ok(page(203, 800)))
      .mockResolvedValueOnce(ok(page(1005, 2)))
      .mockResolvedValueOnce(ok(page(1007, 1)));
    await open();
    await click("Open log of Build");
    expect(log).toHaveBeenCalledExactlyOnceWith({ job: "51", from: -200, count: 200 });
    expect(content()).toContain("77 earlier lines were lost");
    expect(content()).toContain("[cut]");
    expect(region().querySelector('[data-log-line="1004"] [data-hidden-character]')).toBeTruthy();
    const copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    await click("Copy lines");
    expect(copy).toHaveBeenCalledWith("L1003\nend\u202e");
    await click("Load earlier");
    await click("Load later");
    await click("Load later");
    expect(log.mock.calls.map(([v]) => [v.from, v.count])).toEqual([
      [-200, 200],
      [3, 1000],
      [203, 800],
      [1005, 1000],
      [1007, 1000],
    ]);
    expect(content()).toContain("Lines 3–1007");
    await click("Copy lines");
    expect(copy.mock.lastCall![0].split("\n")).toHaveLength(1005);
    expect(region().querySelectorAll("[data-log-line]").length).toBeLessThan(60);
  });
  test("10,000 held lines evict the far end in both directions", async () => {
    const { log } = setup();
    await open();
    await click("Open log of Build");
    for (let i = 0; i < 10; i++) await click("Load earlier");
    expect(content()).toContain("Lines 39801–49800");
    await click("Load later");
    expect(log).toHaveBeenLastCalledWith({ job: "51", from: 49801, count: 200 });
    expect(content()).toContain("Lines 40001–50000");
    const copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    await click("Copy lines");
    expect(copy.mock.lastCall![0].split("\n")).toEqual(
      Array.from({ length: 10000 }, (_, i) => "Build step " + (40001 + i)),
    );
  });
  test("search commands, 200 literal code points, match focus, backwards and forwards, and fresh tail", async () => {
    const { log, search } = setup();
    await open();
    await click("Open log of Build");
    const target = region().querySelector<HTMLElement>("[data-log-line]")!;
    expect(fireEvent.keyDown(region(), { key: "f", ctrlKey: true })).toBe(true);
    target.focus();
    fireEvent.keyDown(target, { key: "f", ctrlKey: true, repeat: true });
    expect(document.activeElement).toBe(target);
    fireEvent.keyDown(target, { key: "f", ctrlKey: true });
    expect(document.activeElement).toBe(input());
    expect(forgeActions()?.search?.()).toBe(input());
    await enter();
    const query = "😀".repeat(200);
    change(query + "x");
    await enter();
    expect(search).not.toHaveBeenCalled();
    search.mockResolvedValueOnce(ok({ matches: [10, 12, 3000], more: true }));
    change(query);
    await enter();
    expect(search).toHaveBeenCalledExactlyOnceWith({ job: "51", text: query });
    expect(content()).toContain("3 matches · More matches: narrow the search");
    expect(log).toHaveBeenLastCalledWith({ job: "51", from: 10, count: 200 });
    const focused = () => document.activeElement?.getAttribute("data-log-line");
    expect(focused()).toBe("10");
    await enter();
    expect(focused()).toBe("12");
    await enter(true);
    expect(focused()).toBe("10");
    expect(log).toHaveBeenCalledTimes(2);
    await enter(true);
    expect(focused()).toBe("3000");
    expect(log).toHaveBeenLastCalledWith({ job: "51", from: 3000, count: 200 });
    await click("Refresh log");
    expect(log).toHaveBeenLastCalledWith({ job: "51", from: -200, count: 200, refresh: true });
    expect(content()).not.toContain("More matches");
    expect(content()).toContain("Lines 49801–50000");
  });
  test("empty, unavailable and failed logs are distinct, and a rate limit retains the last window without retry", async () => {
    const { log } = setup();
    log
      .mockResolvedValueOnce(failed("No log yet", "not_found"))
      .mockResolvedValueOnce(failed("Download failed", "forge_failed"))
      .mockResolvedValueOnce(ok({ ...page(1, 0, 0), dropped: 0, complete: true }))
      .mockResolvedValueOnce(ok(page(1, 2)))
      .mockResolvedValueOnce(failed("Wait", "forge_rate_limited"));
    await open();
    await click("Open log of Build");
    expect(content()).toContain("No log yet");
    expect(content()).not.toContain("empty");
    await click("Refresh log");
    expect(content()).toContain("Download failed");
    await click("Refresh log");
    expect(content()).toContain("The log is empty.");
    await click("Refresh log");
    await click("Refresh log");
    expect(content()).toContain("Lines 1–2");
    expect(content()).toContain("Wait");
    await act(() => vi.advanceTimersByTimeAsync(3600000));
    expect(log).toHaveBeenCalledTimes(5);
  });
  test("a literal search reaches 200 matches, virtual scrolling draws distant lines, and no result never jumps", async () => {
    const { log, search } = setup();
    await open();
    await click("Open log of Build");
    const viewport = region().querySelector("[data-log-line]")!.parentElement!.parentElement!;
    fireEvent.scroll(viewport, { target: { scrollTop: 0 } });
    expect(region().querySelector('[data-log-line="49801"]')).toBeTruthy();
    input().focus();
    change("x");
    await enter();
    expect(content()).toContain("0 matches");
    expect(log).toHaveBeenCalledTimes(1);
    change("step");
    await enter(true);
    expect(search).toHaveBeenCalledTimes(2);
    expect(content()).toContain("200 matches");
    expect(log).toHaveBeenLastCalledWith({ job: "51", from: 200, count: 200 });
    expect(document.activeElement?.getAttribute("data-log-line")).toBe("200");
  });

  test("search respects literal spaces, NUL, repeated and composing Enter, with no automatic retry", async () => {
    const { search } = setup();
    await open();
    await click("Open log of Build");
    input().focus();
    change("a\0b");
    await enter();
    expect(search).not.toHaveBeenCalled();
    change("  ");
    await act(async () => {
      handledShortcut(input(), "Enter", { ctrlKey: true, shiftKey: true });
      fireEvent.keyDown(input(), { key: "Enter", repeat: true });
      fireEvent.keyDown(input(), { key: "Enter", isComposing: true });
    });
    expect(search).not.toHaveBeenCalled();
    search.mockResolvedValueOnce(failed("Limited", "forge_rate_limited"));
    await enter();
    await act(() => vi.advanceTimersByTimeAsync(3600000));
    expect(search).toHaveBeenCalledExactlyOnceWith({ job: "51", text: "  " });
    expect(content()).toContain("Limited");
  });
  test("filling earlier lines stops on an empty, gapped, overlapping, dropped, failed, overrunning or retired page", async () => {
    for (const reason of ["empty", "gap", "overlap", "dropped", "failure", "overrun", "retired"]) {
      const f = createMockForgeSource("p1");
      const reply = page(
        reason === "gap" ? 4 : reason === "overlap" ? 2 : 3,
        reason === "empty" ? 0 : reason === "overrun" ? 4 : 1,
      );
      if (reason === "dropped") reply.dropped++;
      const log = vi
        .spyOn(f, "log")
        .mockResolvedValueOnce(ok(page(1, 2)))
        .mockResolvedValueOnce(reason === "failure" ? failed("failed") : ok(reply));
      const result = await extendLog(
        f,
        "51",
        page(6, 10),
        true,
        () => reason !== "retired",
        vi.fn(),
      );
      expect(result.ok, reason).toBe(false);
      expect(log, reason).toHaveBeenCalledTimes(reason === "retired" ? 1 : 2);
      expect(log, reason).toHaveBeenNthCalledWith(1, { job: "51", from: 1, count: 5 });
    }
  });
});
