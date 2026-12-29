import { expect, test } from "vite-plus/test";
import { itemContentSchema } from "./timeline.ts";
import { entityKinds, pullRequestSummarySchema } from "./directory.ts";
import { encodeMessage } from "./messages.ts";
import { methods } from "./methods.ts";
import { pullRequestSchema } from "./pull-requests.ts";

const max = Number.MAX_SAFE_INTEGER;
const ref = "鲸".repeat(85);
const line = "🌊".repeat(256);
const body = "🌊".repeat(65_535) + "\n";
const publish = methods["pullRequests.publish"];
const input = {
  session: "s",
  title: line,
  body,
  base: ref,
  draft: true,
  commit: { all: false, message: "🌊".repeat(20000) },
};

test("publish trims the title and commit message only and checks characters, branch syntax and bytes", () => {
  expect(
    publish.params.parse({
      ...input,
      title: " " + line + " ",
      commit: { ...input.commit, message: input.commit.message + " " },
    }),
  ).toEqual(input);
  expect(publish.params.parse({ session: "s", title: "t", body: "", draft: false })).toEqual({
    session: "s",
    title: "t",
    body: "",
    draft: false,
  });
  for (const invalid of [
    { session: "" },
    { title: " " },
    { title: line + "!" },
    { title: "a\nb" },
    { title: "a\rb" },
    { title: "a\u2028b" },
    { body: body + "a" },
    { base: "" },
    { base: "-option" },
    { base: ref + "a" },
    { draft: 1 },
    { commit: { message: " ", all: true } },
    { commit: { message: input.commit.message + "x", all: true } },
    { commit: { message: "m" } },
  ])
    expect(publish.params.safeParse({ ...input, ...invalid }).success).toBe(false);
  expect(methods["pullRequests.refresh"].params.safeParse({ session: "s", force: 1 }).success).toBe(
    false,
  );
});

const url = "https://a/" + "🌊".repeat(1990);
const check = { name: "🌊".repeat(200), state: "pending", url };
const checks = {
  summary: "pending",
  counts: { failed: max, pending: max, skipped: max, passed: max },
  items: Array(100).fill(check),
  truncated: true,
};
const pullRequest = {
  number: max,
  title: "🌊".repeat(300),
  url,
  head: '"'.repeat(255),
  base: '"'.repeat(255),
  state: "merged",
  headCommit: "A".repeat(64),
  linkedBy: "🌊".repeat(32),
  checkedAt: max,
  checks,
};
const repository = { forge: "github", owner: "a".repeat(39), name: "a".repeat(100) };
const watch = {
  state: "paused",
  reason: "rate-limited",
  wakes: 5,
  until: max,
  lastWakeAt: max,
  since: max,
  by: "person",
  pending: 50,
  on: true,
};
const reading = {
  linkedRepository: repository,
  watch,
  pullRequest,
  branch: "🌊".repeat(4096),
  suggestedBase: '"'.repeat(255),
  repository,
  upstream: false,
};

test("the linked session reads compact nullable fields and keeps future watch words", () => {
  const schema = entityKinds.session.data;
  const data = {
    project: "p",
    agent: "test",
    title: "",
    created: 1,
    lastActivity: 1,
    state: "working",
    pullRequest: {
      number: 42,
      state: "draft",
      checks: "none",
      pending: 0,
      failed: 0,
      watch: { state: "next-state", reason: "another-reason", wakes: 5 },
    },
  };
  expect(schema.parse(data)).toStrictEqual(
    schema.parse({ ...data, parent: null, archivedAt: null, limitWait: null }),
  );
  expect(schema.parse(data).pullRequest?.watch).toEqual(data.pullRequest.watch);
  expect(
    schema.parse({ ...data, pullRequest: { ...data.pullRequest, watch: null } }).pullRequest?.watch,
  ).toBeNull();
});
test("watch accepts only bounded targets, counts, times and canonical automatic numbers", () => {
  const { params, result } = methods["pullRequests.watch"];
  const valid = { session: "s".repeat(200), repository, number: 2147483647, on: false };
  expect(params.parse(valid)).toEqual(valid);
  for (const change of [
    { session: "" },
    { session: "s".repeat(201) },
    { number: 0 },
    { number: 2147483648 },
    { number: 1.5 },
    { on: "true" },
    { repository: { ...repository, owner: "a".repeat(40) } },
    { repository: { ...repository, name: "a".repeat(101) } },
  ])
    expect(params.safeParse({ ...valid, ...change }).success).toBe(false);
  expect(result.parse({ watch })).toEqual({ watch });
  expect(JSON.stringify(watch).length).toBeLessThan(1024);
  for (const change of [
    { state: "bad state" },
    { reason: "a".repeat(17) },
    { pending: 51 },
    { wakes: 6 },
    { until: max + 1 },
    { since: -1 },
    { lastWakeAt: 0.5 },
  ])
    expect(result.safeParse({ watch: { ...watch, ...change } }).success).toBe(false);
  for (const automaticId of ["1", "2147483647", undefined, "0", "01", "-1", "1a", "2147483648"])
    expect(
      itemContentSchema.safeParse({ kind: "user", text: "x", automatic: "watch", automaticId })
        .success,
    ).toBe(automaticId === "1" || automaticId === "2147483647");
});
test("the three largest replies stay below 2 MiB with escaping, multibyte text and all four counts", () => {
  const name = "🌊".repeat(200);
  const published = {
    pullRequest,
    commit: "a".repeat(64),
    created: false,
    pushed: { remote: name, branch: name },
  };
  for (const method of [
    "pullRequests.get",
    "pullRequests.refresh",
    "pullRequests.publish",
  ] as const) {
    const input = method === "pullRequests.publish" ? published : reading;
    const result = methods[method].result.parse(input);
    expect(result).toEqual(input);
    expect(encodeMessage({ type: "reply", id: max, result }).length).toBeLessThan(2 * 1024 * 1024);
  }
});

test("the link accepts new link kinds and nullable addresses but keeps the forge limits", () => {
  const valid = {
    ...pullRequest,
    linkedBy: "future",
    url: null,
    headCommit: "f".repeat(40),
    checks: { ...checks, items: [{ ...check, url: null }] },
  };
  expect(pullRequestSchema.parse(valid)).toEqual(valid);
  for (const invalid of [
    { number: 0 },
    { number: max + 1 },
    { linkedBy: "" },
    { linkedBy: pullRequest.linkedBy + "a" },
    { checkedAt: -1 },
    { title: pullRequest.title + "a" },
    { url: url + "a" },
    { head: ref + "x" },
    { base: ref + "x" },
    { headCommit: "a".repeat(41) },
    { headCommit: "g".repeat(40) },
    { state: "other" },
  ])
    expect(pullRequestSchema.safeParse({ ...valid, ...invalid }).success).toBe(false);
  for (const invalid of [
    { items: Array(101).fill(check) },
    { items: [{ ...check, name: check.name + "a" }] },
    { items: [{ ...check, url: url + "a" }] },
    { counts: { ...checks.counts, failed: -1 } },
  ])
    expect(
      pullRequestSchema.safeParse({ ...valid, checks: { ...checks, ...invalid } }).success,
    ).toBe(false);
  for (const invalid of [
    { branch: reading.branch + "x" },
    { repository: { ...repository, owner: repository.owner + "a" } },
    { repository: { ...repository, name: repository.name + "a" } },
  ])
    expect(methods["pullRequests.get"].result.safeParse({ ...reading, ...invalid }).success).toBe(
      false,
    );
  const summary = {
    number: max,
    state: "closed",
    checks: "pending",
    failed: 99999,
    pending: 99999,
  };
  expect(pullRequestSummarySchema.parse(summary)).toEqual(summary);
  for (const invalid of [
    { failed: 100000 },
    { pending: 100000 },
    { failed: -1 },
    { number: 0 },
    { checks: "unknown" },
  ])
    expect(pullRequestSummarySchema.safeParse({ ...summary, ...invalid }).success).toBe(false);
});

test("a summary says that a pull request is landing or leaves it out, and an older app reads both", () => {
  const summary = { number: 42, state: "open", checks: "pending", failed: 0, pending: 1 };
  const landing = { ...summary, landing: true };
  expect(pullRequestSummarySchema.parse(landing)).toEqual(landing);
  expect(pullRequestSummarySchema.parse(summary)).toEqual(summary);
  expect(pullRequestSummarySchema.safeParse({ ...summary, landing: false }).success).toBe(false);
  const older = pullRequestSummarySchema.omit({ landing: true });
  expect(older.parse(landing)).toEqual(summary);
});

test("generation bounds the input, output and largest escaped reply", () => {
  const { params, result } = methods["pullRequests.generate"];
  const session = "🌊".repeat(200);
  const valid = { session, base: ref, includeChanges: false };
  expect(params.parse(valid)).toEqual(valid);
  expect(params.parse({ session: "s", includeChanges: true })).toEqual({
    session: "s",
    includeChanges: true,
  });
  for (const invalid of [
    { session: "" },
    { session: session + "a" },
    { base: "" },
    { base: "-bad" },
    { base: ref + "a" },
    { includeChanges: 1 },
    { includeChanges: undefined },
  ])
    expect(params.safeParse({ ...valid, ...invalid }).success).toBe(false);
  const proposal = {
    title: "🌊".repeat(100),
    body: "🌊".repeat(8000),
    base: ref,
    generated: true,
    cut: false,
  };
  expect(result.parse(proposal)).toEqual(proposal);
  expect(result.parse({ ...proposal, body: "", generated: false, cut: true }).body).toBe("");
  for (const invalid of [
    { title: "" },
    { title: proposal.title + "a" },
    ...Array.from("\n\r\u0085\u2028\u2029", (c) => ({ title: "a" + c + "b" })),
    { body: proposal.body + "a" },
    { base: "" },
    { base: "a..b" },
    { base: ref + "a" },
    { generated: 1 },
    { cut: null },
  ])
    expect(result.safeParse({ ...proposal, ...invalid }).success).toBe(false);
  const largest = result.parse({
    ...proposal,
    title: "\0".repeat(100),
    body: "\0".repeat(8000),
    base: '"'.repeat(255),
  });
  expect(encodeMessage({ type: "reply", id: max, result: largest }).length).toBeLessThan(64 * 1024);
});

test("a check may say how it ended and when it started and finished, and an older one without them still reads", () => {
  const timed = { ...check, result: "cancelled", startedAt: 1, completedAt: max };
  const pending = { ...check, result: null, startedAt: null, completedAt: null };
  for (const item of [check, timed, pending]) {
    const valid = { ...pullRequest, checks: { ...checks, items: [item] } };
    expect(pullRequestSchema.parse(valid)).toEqual(valid);
  }
  for (const invalid of [{ result: "other" }, { startedAt: -1 }, { completedAt: 1.5 }])
    expect(
      pullRequestSchema.safeParse({
        ...pullRequest,
        checks: { ...checks, items: [{ ...check, ...invalid }] },
      }).success,
    ).toBe(false);
});

test("publish preserves a reviewed checkout and generation preserves only valid selected paths", () => {
  const expected = {
    root: "/work",
    branch: "topic",
    head: "a".repeat(40),
    repository: { forge: "github", owner: "acme", name: "widget" },
  };
  expect(publish.params.parse({ ...input, expected }).expected).toEqual(expected);
  expect(
    publish.params.safeParse({ ...input, expected: { ...expected, head: "wrong" } }).success,
  ).toBe(false);
  const generate = methods["pullRequests.generate"].params;
  const selected = { session: "s", includeChanges: true, paths: ["a", "b"] };
  expect(generate.parse(selected)).toEqual(selected);
  expect(generate.safeParse({ ...selected, paths: ["../other"] }).success).toBe(false);
});
