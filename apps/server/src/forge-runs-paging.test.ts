import { expect, test, vi } from "vite-plus/test";
import { encodeMessage, methods, methodExamples, type ForgeRun } from "@whaleshark/protocol";
import { RunSize } from "./forge-run-size.ts";
import { repository, standIn } from "./forge-test-support.ts";
import { detail, jobs, matrix, runPath, step } from "./forge-runs-test-support.ts";
import { root, useSessionServers } from "./test-session-server.ts";

useSessionServers();
vi.setConfig({ testTimeout: 30000 });
const limit = 2 * 1024 * 1024;
const wave = (n: number) => "🌊".repeat(n);
const name = wave(198) + '"\\';
const max = Number.MAX_SAFE_INTEGER;
function measure(run: ForgeRun) {
  const result = methods["forge.run"].result.parse({
    repository: { forge: "github", owner: "acme", name: "widget" },
    run,
  });
  const size = Buffer.byteLength(JSON.stringify(result));
  expect(size).toBeLessThan(limit);
  expect(encodeMessage({ type: "reply", id: max, result }).length).toBeLessThan(16 * 1024 * 1024);
  return size;
}

test("an exact multiple of the job page size needs no empty page", async () => {
  const gh = standIn(root);
  gh.answer({}, { ...detail, ...matrix(50) });
  const run = await gh.forge.readRun(repository, "97", gh.request());
  expect(run.jobs).toHaveLength(50);
  expect(run.jobsMore).toBe(0);
  expect(gh.api().map((call) => call.args[1])).toEqual([
    runPath,
    "repos/acme/widget",
    jobs + 1,
    jobs + 2,
  ]);
});

test.each(["job", "step"])("the last %s fits exactly one byte below 2 MiB", (kind) => {
  const { run } = methods["forge.run"].result.parse(methodExamples["forge.run"].result[0]);
  const repo = { forge: "github" as const, owner: "acme", name: "widget" };
  const sample = run.jobs[0]!;
  const jobs = Array.from({ length: 250 }, (_, i) => ({
    ...sample,
    id: String(i + 1),
    url: "https://a/" + wave(1990),
    name: "",
    steps: kind === "step" && i === 249 ? sample.steps : [],
  }));
  const bytes = () =>
    Buffer.byteLength(JSON.stringify({ repository: repo, run: { ...run, jobs } }));
  let padding = limit - 1 - bytes();
  for (const job of jobs) {
    const n = Math.min(190, Math.floor(padding / 4));
    job.name = wave(n);
    padding -= n * 4;
  }
  const last = jobs.at(-1)!;
  last.name += "x".repeat(padding);
  for (const extra of [0, 1]) {
    last.name += "x".repeat(extra);
    expect(bytes()).toBe(limit - 1 + extra);
    const value: ForgeRun = { ...run, jobs: [], jobsMore: 0 };
    const size = new RunSize(repo, value);
    expect(size.startPage(jobs.length)).toBe(true);
    for (const { steps, ...fields } of jobs) {
      const header = { ...fields, steps: [], stepsMore: steps.length };
      if (!size.addJob(header)) break;
      for (const step of steps) size.addStep(header, step);
    }
    expect(value.jobsMore).toBe(kind === "job" ? extra : 0);
    expect(value.jobs.at(-1)!.stepsMore).toBe(kind === "step" ? extra : 0);
    if (!extra) {
      expect(measure(value)).toBe(limit - 1);
      expect(size.startPage(jobs.length + 10)).toBe(kind === "step");
      expect(value.jobsMore).toBe(kind === "step" ? 10 : 11);
      expect(value.jobs.at(-1)!.stepsMore).toBe(kind === "step" ? 1 : 0);
    }
    expect(measure(value)).toBeLessThan(limit - 1);
  }
});

test("the first 100 steps of each job retain their order", async () => {
  const gh = standIn(root);
  const steps = Array.from({ length: 101 }, (_, i) => ({ ...step, number: i + 1 }));
  gh.answer(
    {},
    {
      ...detail,
      ...matrix(3, (i) => (i === 0 ? { steps } : i === 1 ? { steps: steps.slice(1) } : {})),
    },
  );
  const run = await gh.forge.readRun(repository, "97", gh.request());
  expect(run.jobs.map((job) => job.id)).toEqual(["1", "2", "3"]);
  expect(run.jobsMore).toBe(0);
  expect(run.jobs[0]!.steps.map((step) => step.number)).toEqual(
    steps.slice(0, 100).map((step) => step.number),
  );
  expect(run.jobs[0]!.stepsMore).toBe(1);
  expect(run.jobs[1]!.stepsMore).toBe(0);
  expect(run.jobs[2]!.steps).toHaveLength(1);
  expect(gh.api()).toHaveLength(3);
  measure(run);
});

test("a 301-job run gives later headers priority over trailing steps and stops after 300 jobs", async () => {
  const gh = standIn(root);
  const steps = Array.from({ length: 101 }, (_, i) => ({ ...step, name, number: i + 1 }));
  gh.answer({}, { ...detail, ...matrix(301, (i) => ({ name, steps: i < 25 ? steps : [step] })) });
  const run = await gh.forge.readRun(repository, "97", gh.request());
  expect(run.jobs).toHaveLength(300);
  expect(run.jobsMore).toBe(1);
  expect(gh.api().at(-1)!.args[1]).toBe(jobs + "12");
  expect(gh.api()).toHaveLength(14);
  expect(limit - measure(run)).toBeLessThan(1000);
  expect(run.jobs[0]!.stepsMore).toBe(1);
  expect(run.jobs[0]!.steps[99]!.name).toBe(name);
  const cut = run.jobs.findIndex((job) => job.steps.length < 100);
  expect(cut).toBeGreaterThan(0);
  expect(cut).toBeLessThan(25);
  expect(run.jobs.slice(cut + 1).every((job) => job.steps.length === 0)).toBe(true);
  expect(run.jobs.map((job) => job.steps.length + job.stepsMore)).toEqual(
    Array.from({ length: 300 }, (_, i) => (i < 25 ? 101 : 1)),
  );
});
