import { expect, test } from "vite-plus/test";
import { forgeCommentFooter } from "@whaleshark/protocol";
import { connection, answer, author, date, note, repo } from "./forge-read-test-support.ts";
import { repository, standIn, token } from "./forge-test-support.ts";
import { root, useSessionServers } from "./test-session-server.ts";
import { sha } from "./pull-request-test-support.ts";
import { failedRun, failedStatus, state } from "./watch-test-support.ts";
import { eligible, observe, type Reading, type Watch, type Comment } from "./watch-state.ts";
import { nextCheck, offset, pause, pauseNotice } from "./watches.ts";
import { MethodError } from "./method-error.ts";
import { RateLimit } from "./forge-run.ts";
import { message } from "./watch-message.ts";

useSessionServers();
function empty(): Watch {
  return {
    since: 0,
    offset: 13,
    wakes: 0,
    failed: [],
    events: [],
    cursor: null,
    dropped: 0,
    more: false,
    missing: false,
    retries: 0,
  };
}
const failed = { id: "a", name: "build", state: "failed" as const, url: null, at: 1 };
function read(headCommit = sha, checks: Reading["checks"] = [], comments: Comment[] = []): Reading {
  return {
    pull: {
      number: 42,
      headCommit,
      state: "open",
      head: "topic",
      base: "main",
      url: null,
      title: "test",
      checks: {
        counts: {
          passed: 1,
          failed: checks.filter((c) => c.state === "failed").length,
          skipped: 0,
          pending: checks.filter((c) => c.state === "pending").length,
        },
        items: checks,
        summary: "passed",
        truncated: false,
      },
    },
    checks,
    comments,
    more: false,
    missing: false,
  };
}
function comment(id: string, at = 1, body = "hello"): Comment {
  return { kind: "comment", at, id, author: null, body };
}
test("twenty colliding offsets spread across the minute and return to the same phase after gaps", () => {
  const used = new Set<number>();
  for (let i = 0; i < 20; i++) used.add(offset("same", used));
  expect(used.size).toBe(20);
  for (const second of used) {
    const first = nextCheck(0, second);
    expect(first).toBeGreaterThan(0);
    expect(first).toBeLessThanOrEqual(60000);
    expect(first % 60000).toBe(second * 1000);
    expect(nextCheck(first, second)).toBe(first + 60000);
    expect(nextCheck(first + 245000, second)).toBe(first + 300000);
  }
});
test("pauses use the rate deadline, sign-in interval or capped exponential delays", () => {
  const w = empty();
  for (const minutes of [1, 2, 4, 8, 15, 15]) {
    pause(w, new MethodError("too_large", ""), 100);
    expect(w.pause?.until).toBe(100 + minutes * 60000);
  }
  for (const code of ["forge_signed_out", "forge_unavailable"]) {
    pause(w, new MethodError(code, ""), 0);
    expect(w.pause?.until).toBe(600000);
  }
  for (const reset of [0, 90000, 7200000]) {
    pause(w, new RateLimit(0, reset), 0);
    expect(w.pause).toEqual({
      reason: "rate-limited",
      until: (reset ? Math.min(reset, 3600000) : 60000) + 13000,
    });
  }
});
test("the notice of a pause says why in plain words, and when the next try is", () => {
  const until = new Date(2026, 5, 1, 16, 5).getTime();
  expect(pauseNotice(7, { reason: "unavailable", until })).toBe(
    "Paused watching #7: GitHub could not be read. Next try at 16:05.",
  );
  expect(pauseNotice(7, { reason: "rate-limited", until })).toContain("rate limit is used up");
  expect(pauseNotice(7, { reason: "signed-out", until })).toContain("GitHub is not signed in");
});
test("a failure is kept once per id and head including dropped events, and overflow is refused", () => {
  const w = empty();
  const first = read(sha, [failed, { ...failed, id: "wait", state: "pending" }]);
  expect(observe(w, first, true)).toBe(1);
  for (let i = 0; i < 59; i++) expect(observe(w, first, true)).toBe(0);
  w.events = [];
  for (let i = 1; i < 1000; i++)
    expect(
      observe(w, { ...read(sha, [{ ...failed, id: String(i) }]), incompleteChecks: true }, true),
    ).toBe(1);
  expect(w.events).toHaveLength(50);
  expect(w.dropped).toBe(949);
  expect(observe(w, first, true)).toBe(0);
  expect(observe(w, read(sha, [{ ...failed, id: "overflow" }]), true)).toBe("overflow");
  expect(observe(w, read("b", [failed]), true)).toBe(1);
  expect(w.events).toHaveLength(1);
  expect(w.failed).toEqual(["a"]);
});
test("baseline, inclusive ties, ignored and overflowed comments advance together without waking on omissions", () => {
  const w = empty();
  const take = (comments: Comment[]) => observe(w, read(sha, [], comments), true);
  expect(take([comment("old")])).toBe(0);
  expect(
    take([comment("old", 1, "edit"), comment("new"), { ...comment("hidden"), body: undefined }]),
  ).toBe(1);
  expect(take([comment("hidden")])).toBe(0);
  const tied = Array.from({ length: 50 }, (_, i) => comment(String(i), 2));
  expect(take(tied)).toBe(50);
  expect(w.dropped).toBe(1);
  expect(take([comment("extra", 2)])).toBe(1);
  expect(take([comment("later", 2)])).toBe(0);
  expect(w.more).toBe(true);
  expect(w.events).toHaveLength(50);
  expect(w.events[0]!.id).toBe("1");
  w.events = [];
  expect(eligible(w, 500000)).toBe(false);
  expect(take([comment("later", 3)])).toBe(1);
});
test("only a clean different head checked after the failure turn can fix the fifth wake", () => {
  for (const failure of [true, false]) {
    const w = empty();
    w.wakes = 5;
    w.last = { at: 0, head: sha, failure };
    observe(w, read("b"), false);
    expect(w.wakes).toBe(5);
    expect(w.stopped).toBeUndefined();
    if (failure) {
      observe(w, read("b", [{ ...failed, state: "pending" }]), true);
      expect(w.stopped).toBeUndefined();
      expect(eligible(w, 500000)).toBe(false);
    }
    observe(w, read("b"), true);
    expect(w.wakes).toBe(failure ? 0 : 5);
    expect(w.stopped).toBe(failure ? undefined : "five-wakes");
  }
  for (const reading of [read(sha), read("b", [failed]), read("b")]) {
    if (reading.pull.headCommit === "b" && !reading.checks.length)
      reading.pull.checks.counts.passed = 0;
    const w = empty();
    w.wakes = 5;
    w.last = { at: 0, head: sha, failure: true };
    observe(w, reading, true);
    expect(w.stopped).toBe("five-wakes");
  }
});
test("an unmarked reply loop ends at five even if a sixth event is available", () => {
  const w = empty();
  observe(w, read(), true);
  for (let i = 1; i <= 6; i++) {
    observe(w, read(sha, [], [comment(String(i), i)]), true);
    const now = i * 300000;
    if (i === 6) {
      expect(w.stopped).toBe("five-wakes");
      expect(eligible(w, now)).toBe(false);
      break;
    }
    if (i > 1) expect(eligible(w, now - 1)).toBe(false);
    expect(eligible(w, now)).toBe(true);
    w.last = { at: now, head: sha, failure: false, entry: "queued" };
    expect(eligible(w, now + 300000)).toBe(false);
    w.last.entry = undefined;
    w.last.turn = i;
    expect(eligible(w, now + 300000)).toBe(false);
    w.last.turn = undefined;
    w.wakes++;
    w.events = [];
  }
});
test("logs and comments are bounded, quoted, scrubbed and removed in priority order", () => {
  const w = empty();
  const logs = new Map();
  for (let i = 0; i < 25; i++) {
    w.events.push({ kind: "failure", name: "check" + i + "\n\u202e", at: 0, id: String(i) });
    logs.set(String(i), {
      total: 41,
      complete: false,
      lines: Array.from({ length: 41 }, (_, line) => ({
        line,
        text: line === 0 ? "omit" : line === 1 ? "x".repeat(310) : "log " + line,
        cut: false,
      })),
    });
  }
  for (let i = 0; i < 12; i++) w.events.push(comment(String(i), 1, "hello\r\nsecret " + token));
  const render = () =>
    message(w, { number: 42, repository }, logs, (s) => s.replaceAll("secret", "***"));
  const text = render();
  expect(text.match(/> Check failed:/g)).toHaveLength(23);
  expect(text.match(/Last 40 lines/g)).toHaveLength(3);
  expect(text.match(/> log /g)).toHaveLength(3 * 39);
  expect(text.match(/> Comment by ghost/g)).toHaveLength(10);
  expect(text).toContain("> " + "x".repeat(299) + "…");
  expect(text).toContain("check0??");
  expect(text).toContain("> hello\n> *** ***");
  expect(text).not.toContain("omit\n");
  expect(text).not.toContain(token);
  expect(text).toContain("2 more comments");
  for (const event of w.events) if (event.kind !== "failure") event.body = "🐋".repeat(3000);
  expect(Buffer.byteLength(render())).toBeLessThanOrEqual(32768);
  expect(render()).not.toContain("> log ");
  expect(render()).toContain("🐋".repeat(1999) + "…");
});
test("one state read covers both check kinds and submitted lines on older reviews; bodies use the shared footer", async () => {
  const gh = standIn(root);
  const review = {
    id: "rev",
    author,
    state: "APPROVED",
    submittedAt: date,
    comments: connection([
      { ...note, id: "line", createdAt: "2020-01-01", path: "src/file", line: 3 },
      { ...note, id: "reply", replyTo: { id: "old" }, publishedAt: date, path: "../bad" },
    ]),
  };
  const Watch = state([failedRun, failedStatus], {
    comments: connection([note]),
    reviews: connection([review, { state: "PENDING" }]),
  });
  gh.answer(Watch, {
    WatchBodies: answer({
      nodes: [
        { id: note.id, __typename: "IssueComment", body: "hello\n" + forgeCommentFooter + " \n" },
        { id: "rev", __typename: "PullRequestReview", body: forgeCommentFooter },
        { id: "line", __typename: "PullRequestReviewComment", body: forgeCommentFooter + " here" },
        { id: "reply", __typename: "PullRequestReviewComment", body: "x".repeat(2001) },
      ],
    }),
  });
  const run = (since: WatchCursor) => gh.forge.watchState(repository, 42, since, gh.request());
  type WatchCursor = Watch["cursor"];
  const baseline = await run(null);
  expect(gh.api()).toHaveLength(1);
  expect(baseline.checks).toMatchObject([
    { id: "check", job: "23", run: "97" },
    { id: "status", state: "failed" },
  ]);
  const data = await run({ at: Date.parse(date), ids: [] });
  expect(gh.api()).toHaveLength(3);
  expect(data.comments.map((c) => c.body)).toEqual([
    undefined,
    undefined,
    forgeCommentFooter + " here",
    "x".repeat(1999) + "…",
  ]);
  expect(data.comments[2]).toMatchObject({ line: 3, path: "src/file", at: Date.parse(date) });
  expect(data.comments[3]?.path).toBeUndefined();
});
test("a watch learns in its one request that a pull request is landing, and that it no longer is", async () => {
  const gh = standIn(root);
  const off = { autoMergeRequest: null, isInMergeQueue: false };
  for (const [index, [fields, landing]] of (
    [
      [off, false],
      [{ ...off, autoMergeRequest: { enabledAt: date } }, true],
      [{ ...off, isInMergeQueue: true }, true],
      [off, false],
    ] as const
  ).entries()) {
    gh.answer(state([], fields));
    const reading = await gh.forge.watchState(repository, 42, null, gh.request());
    expect(reading.details).toHaveProperty("landing", landing);
    expect(gh.api()).toHaveLength(index + 1);
  }
});
test("a watched check keeps its approval link and wakes only if it later fails", async () => {
  const gh = standIn(root);
  const held = {
    ...failedRun,
    conclusion: "ACTION_REQUIRED",
    url: "https://github.com/acme/widget/actions/runs/97",
  };
  gh.answer(state([held], {}, { checkRunCountsByState: [{ state: "ACTION_REQUIRED", count: 1 }] }));
  const refresh = () => gh.forge.watchState(repository, 42, null, gh.request());
  const reading = await refresh();
  const w = empty();
  expect(observe(w, reading, true)).toBe(0);
  expect(reading.pull.checks).toMatchObject({
    held: 1,
    items: [{ result: "needs-action", approvalRun: "97" }],
  });
  gh.answer(state([failedRun]));
  expect(observe(w, await refresh(), true)).toBe(1);
  expect(w.events).toMatchObject([{ kind: "failure", id: "check" }]);
});

test.each(["SUCCESS", "ACTION_REQUIRED"])(
  "a failure after a page of %s takes priority on the same commit",
  async (stateName) => {
    const gh = standIn(root);
    const first = Array.from({ length: 100 }, (_, i) => ({
      ...failedRun,
      id: "p" + i,
      conclusion: stateName,
    }));
    const counts = {
      checkRunCountsByState: [
        { state: stateName, count: 100 },
        { state: "FAILURE", count: 1 },
      ],
      totalCount: 101,
    };
    gh.answer(state(first, {}, { ...counts, pageInfo: { hasNextPage: true, endCursor: "next" } }), {
      WatchChecks: repo({
        nameWithOwner: "acme/widget",
        object: {
          oid: sha,
          statusCheckRollup: { contexts: { ...connection([failedRun]), ...counts } },
        },
      }),
    });
    const data = await gh.forge.watchState(repository, 42, null, gh.request());
    expect(gh.api()).toHaveLength(2);
    expect(JSON.parse(gh.api()[1]!.input).variables.oid).toBe(sha);
    expect(data.pull.checks.truncated).toBe(true);
    expect(data.checks).toHaveLength(100);
    expect(data.checks[0]?.id).toBe("check");
    expect(data.missing).toBe(false);
  },
);
test("after a thousand contexts missing failures are reported without a guessed result", async () => {
  const gh = standIn(root);
  const group = (page: number) =>
    Array.from({ length: 100 }, (_, i) => ({
      ...failedStatus,
      id: "p" + (page * 100 + i),
      state: "SUCCESS",
    }));
  const counts = {
    checkRunCountsByState: [
      { state: "SUCCESS", count: 1000 },
      { state: "FAILURE", count: 1 },
    ],
    totalCount: 1001,
    pageInfo: { hasNextPage: true, endCursor: "next" },
  };
  const pages = Array.from({ length: 9 }, (_, i) =>
    repo({
      nameWithOwner: "acme/widget",
      object: {
        oid: sha,
        statusCheckRollup: { contexts: { ...connection(group(i + 1)), ...counts } },
      },
    }),
  );
  gh.answer(state(group(0), {}, counts), { WatchChecks: pages });
  const read = await gh.forge.watchState(repository, 42, null, gh.request());
  expect(gh.api()).toHaveLength(10);
  expect(read.missing).toBe(true);
  expect(read.pull.checks.counts.failed).toBe(1);
  expect(read.checks).toHaveLength(100);
});
test("a single deadline covers all pages, and a response over the byte cap fails safely", async () => {
  const gh = standIn(root);
  const run = () => gh.forge.watchState(repository, 42, { at: 0, ids: [] }, gh.request());
  gh.answer(state([], { comments: connection([note]) }), { WatchBodies: { wait: "forever" } });
  const reading = run();
  await gh.waitFor(2);
  gh.clock.advance(30000);
  await expect(reading).rejects.toMatchObject({ code: "timed_out" });
  gh.answer({ ...state(), bytes: 4 * 1024 * 1024 + 1 });
  await expect(run()).rejects.toMatchObject({ code: "too_large" });
});
test("fifty candidates cost five body reads and a wrong kind or oversized body rejects the check", async () => {
  const gh = standIn(root);
  const items = Array.from({ length: 50 }, (_, i) => ({ ...note, id: "i" + i }));
  const Watch = state([], { comments: connection(items, null, 51) });
  const bodies = items.map(({ id }) => ({ id, __typename: "IssueComment", body: "hello" }));
  const run = () => gh.forge.watchState(repository, 42, { at: 0, ids: [] }, gh.request());
  gh.answer(Watch, {
    WatchBodies: Array.from({ length: 5 }, (_, i) =>
      answer({ nodes: bodies.slice(i * 10, i * 10 + 10) }),
    ),
  });
  expect((await run()).more).toBe(true);
  expect(gh.api()).toHaveLength(6);
  for (const change of [
    { __typename: "PullRequestReview" },
    { id: "wrong" },
    { body: "x".repeat(65537) },
  ]) {
    gh.answer(Watch, {
      WatchBodies: answer({ nodes: [{ ...bodies[0], ...change }, ...bodies.slice(1, 10)] }),
    });
    await expect(run()).rejects.toMatchObject({ code: change.body ? "too_large" : "forge_failed" });
  }
});

test("a rate pause leaves the first ordinary retry at one minute", () => {
  const w = empty();
  pause(w, new RateLimit(0, 90000), 0);
  pause(w, new MethodError("forge_failed", ""), 103000);
  expect(w.pause?.until).toBe(163000);
});
test("the fifth wake blocks delivery, missing checks cannot reset it and dropped counts saturate", () => {
  const w = empty();
  w.wakes = 5;
  w.events = [comment("waiting")];
  expect(eligible(w, 0)).toBe(false);
  w.last = { at: 0, head: sha, failure: true };
  const capped = { ...w, events: [...w.events] };
  observe(capped, { ...read("b"), incompleteChecks: true }, true);
  expect(capped.stopped).toBe("five-wakes");
  observe(w, { ...read("b"), missing: true }, true);
  expect(w.stopped).toBe("five-wakes");
  const active = empty();
  active.dropped = 99998;
  active.events = Array.from({ length: 50 }, (_, i) => comment(String(i)));
  observe(active, read(sha, [failed, { ...failed, id: "b" }]), true);
  expect(active.dropped).toBe(99999);
});
test.each([
  ["number", state([], { number: 43 })],
  ["head", state([], { headRefOid: "b".repeat(40) })],
  [
    "repository",
    repo({
      nameWithOwner: "other/widget",
      pullRequest: {
        ...(state().json.data as { repository: { pullRequest: object } }).repository.pullRequest,
      },
    }),
  ],
  [
    "absent success",
    state([], {}, { totalCount: 1, checkRunCountsByState: [{ state: "SUCCESS", count: 1 }] }),
  ],
  [
    "contradictory success",
    state([failedStatus], {}, { checkRunCountsByState: [{ state: "SUCCESS", count: 1 }] }),
  ],
] as const)("rejects a mismatched watch result for %s", async (_, response) => {
  const gh = standIn(root);
  gh.answer(response);
  await expect(gh.forge.watchState(repository, 42, null, gh.request())).rejects.toMatchObject({
    code: "forge_failed",
  });
});
test("a queued check without timestamps is still pending", async () => {
  const gh = standIn(root);
  gh.answer(
    state(
      [{ ...failedRun, status: "QUEUED", conclusion: null, startedAt: null, completedAt: null }],
      {},
      { checkRunCountsByState: [{ state: "QUEUED", count: 1 }] },
    ),
  );
  expect((await gh.forge.watchState(repository, 42, null, gh.request())).checks[0]?.state).toBe(
    "pending",
  );
});
test("job tails limit both the records scrubbed and the physical lines quoted", () => {
  const w = empty();
  w.events = [{ kind: "failure", id: "a", at: 1, name: "task" }];
  const logs = new Map();
  logs.set("a", {
    total: 41,
    complete: true,
    lines: Array.from({ length: 41 }, (_, i) => ({
      line: i + 1,
      text: i === 0 ? "outside" : i === 1 ? "discard\nsecond" : "next",
      cut: false,
    })),
  });
  const seen: string[] = [];
  const text = message(w, { number: 42, repository }, logs, (s) => {
    seen.push(s);
    return s;
  });
  expect(seen.join(" ")).not.toContain("outside");
  expect(text).not.toContain("discard");
  expect(text).toContain("> second");
  expect(text.match(/^> next$/gm)).toHaveLength(39);
});
