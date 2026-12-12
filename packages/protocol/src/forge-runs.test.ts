import { expect, test } from "vite-plus/test";
import { methodExamples } from "./examples.ts";
import { encodeMessage } from "./messages.ts";
import { methods } from "./methods.ts";
import { pullRequestSchema } from "./pull-requests.ts";
import { byteLength } from "./worktrees.ts";

const target = { project: "proj" };
const max = Number.MAX_SAFE_INTEGER;
const number = 2 ** 31 - 1;
const points = (n: number) => "🌊".repeat(n);
const id = "9".repeat(40);
const cursor = "x".repeat(512);
const branch = points(63) + '"\\a';
const runs = methods["forge.runs"];
const run = methods["forge.run"];

test("run requests validate ids, filters and pagination before lookup", () => {
  for (const value of ["1", id]) expect(run.params.parse({ target, run: value }).run).toBe(value);
  for (const value of [1, "", "0", "01", "+1", "1.0", "1e3", " 1", "1\0", "1\n", id + "1", "a/b"])
    expect(run.params.safeParse({ target, run: value }).success).toBe(false);
  const filter = { branch, event: "a_".repeat(25), actor: points(39) };
  const params = { target, filter, cursor, limit: 50, refresh: true };
  expect(runs.params.parse(params)).toEqual(params);
  for (const status of ["queued", "running", "completed", "failed", "passed"])
    for (const pullRequest of [1, number])
      expect(
        runs.params.safeParse({ target, limit: 1, filter: { status, pullRequest } }).success,
      ).toBe(true);
  for (const invalid of [
    { limit: 0 },
    { limit: 51 },
    { limit: 1.5 },
    { cursor: cursor + "x" },
    { cursor: "\0" },
    { refresh: 0 },
  ])
    expect(runs.params.safeParse({ ...params, ...invalid }).success).toBe(false);
  for (const invalid of [
    { branch: "" },
    { branch: branch + "x" },
    { branch: "x\0" },
    { branch, pullRequest: 1 },
    { event: "" },
    { event: "A" },
    { event: "x-1" },
    { event: "a".repeat(51) },
    { event: "push\0" },
    { status: "waiting" },
    { actor: "" },
    { actor: "x\0" },
    { actor: points(40) },
    { pullRequest: 0 },
    { pullRequest: 1.5 },
    { pullRequest: number + 1 },
  ])
    expect(runs.params.safeParse({ ...params, filter: invalid }).success).toBe(false);
});

test("a check keeps both opaque ids or neither, including older linked pull requests", () => {
  const schema = pullRequestSchema.shape.checks;
  const old = methods["pullRequests.publish"].result.parse(
    methodExamples["pullRequests.publish"].result[0],
  ).pullRequest.checks;
  expect(schema.parse(old)).toEqual(old);
  const check = old.items[0]!;
  const withIds = { ...check, run: "r".repeat(40), job: "j".repeat(40) };
  expect(schema.parse({ ...old, items: [withIds] }).items).toEqual([withIds]);
  for (const invalid of [
    { run: "a" },
    { job: "a" },
    { run: "", job: "1" },
    { run: id, job: id + "x" },
    { run: id + "x", job: id },
  ])
    expect(schema.safeParse({ ...old, items: [{ ...check, ...invalid }] }).success).toBe(false);
});

const summary = {
  ...runs.result.parse(methodExamples["forge.runs"].result[0]).items[0],
  id,
  number: max,
  attempt: max,
  title: points(300),
  workflow: points(200),
  event: points(50),
  branch,
  headCommit: "f".repeat(64),
  actor: { login: points(39) },
  pullRequests: Array(10).fill(number),
  createdAt: max,
  startedAt: max,
  updatedAt: max,
  url: "https://a/" + points(1990),
};
const page = {
  repository: { forge: "github", owner: "a".repeat(39), name: "b".repeat(100) },
  total: max,
  unreadable: max,
  next: cursor,
  capped: false,
  items: Array(50).fill(summary),
};

test("fifty maximum run summaries with escaped branches fit below 1 MiB in one frame", () => {
  const result = runs.result.parse(page);
  const bytes = byteLength(JSON.stringify(result));
  expect(bytes).toBeGreaterThan(500_000);
  expect(bytes).toBeLessThan(1024 * 1024);
  expect(encodeMessage({ type: "reply", id: max, result }).length).toBeLessThan(1024 * 1024);
  expect(runs.result.safeParse({ ...page, items: Array(51).fill(summary) }).success).toBe(false);
  for (const invalid of [
    { id: "" },
    { id: id + "x" },
    { number: 0 },
    { attempt: 0 },
    { number: max + 1 },
    { title: points(301) },
    { workflow: points(201) },
    { event: points(51) },
    { branch: branch + "x" },
    { headCommit: "a".repeat(39) },
    { status: "pending" },
    { result: "success" },
    { actor: { login: points(40) } },
    { pullRequests: [number + 1] },
    { pullRequests: Array(11).fill(1) },
    { createdAt: -1 },
    { startedAt: max + 1 },
    { updatedAt: 1.5 },
    { url: points(2001) },
  ])
    expect(runs.result.safeParse({ ...page, items: [{ ...summary, ...invalid }] }).success).toBe(
      false,
    );
});

test("jobs and steps enforce count, name, timestamp, number and id bounds", () => {
  const sample = run.result.parse(methodExamples["forge.run"].result[0]);
  const step = {
    ...sample.run.jobs[0]!.steps[0]!,
    number: max,
    name: points(200),
    completedAt: max,
  };
  const job = { ...sample.run.jobs[0]!, name: points(200), id, steps: [step], stepsMore: max };
  const valid = (fields: object) =>
    run.result.safeParse({ ...sample, run: { ...sample.run, ...fields } }).success;
  expect(valid({ jobs: Array(300).fill(job), jobsMore: max })).toBe(true);
  expect(valid({ jobs: Array(301).fill(job) })).toBe(false);
  expect(valid({ jobsMore: -1 })).toBe(false);
  expect(valid({ jobs: [{ ...job, steps: Array(100).fill(step) }] })).toBe(true);
  for (const fields of [
    { id: id + "1" },
    { name: points(201) },
    { stepsMore: max + 1 },
    { completedAt: -1 },
    { steps: Array(101).fill(step) },
    ...[{ number: 0 }, { name: points(201) }, { startedAt: 1.5 }, { completedAt: -1 }].map(
      (fields) => ({ steps: [{ ...step, ...fields }] }),
    ),
  ])
    expect(valid({ jobs: [{ ...job, ...fields }] })).toBe(false);
});
