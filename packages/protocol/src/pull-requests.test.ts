import { expect, test } from "vite-plus/test";
import { pullRequestSummarySchema } from "./directory.ts";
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
const reading = {
  pullRequest,
  branch: "🌊".repeat(4096),
  suggestedBase: '"'.repeat(255),
  repository,
  upstream: false,
};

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
