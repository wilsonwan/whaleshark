import { readFileSync } from "node:fs";
import { expect, test } from "vite-plus/test";
import { uncheckedReason, type CheckRun } from "./nightly-checks.ts";
import { GitHubStandIn } from "./nightly-stand-in.ts";
import { load } from "./repository-yaml.ts";

const workflow = `
jobs:
  changes: { name: Find }
  server: { name: Server, needs: changes }
  android: { name: Android, needs: [changes] }
  rehearsal: { name: Rehearsal, needs: changes, if: "github.event_name == 'pull_request' && true" }
  gate: { needs: [changes, server, android, rehearsal], if: always() }
`;
const nightly = "0.0.1-nightly.20261222.1";
const oid = (number: number) => String(number).padStart(8, "0").padEnd(40, "0");

type Results = Record<string, string | undefined>;

/** `main` with one commit for each entry of `history`, the newest first, and its run of `check`. */
function main(history: Results[], states: Record<number, Partial<CheckRun>> = {}) {
  const commits = history.map((_, index) => ({ oid: oid(history.length - index), title: "" }));
  const github = new GitHubStandIn(commits, () => new Date());
  github.runs = history.map((results, index) => {
    const jobs = Object.entries({ Find: "success", Rehearsal: "skipped", ...results });
    const bad = jobs.find(([, result]) => !["success", "skipped", undefined].includes(result));
    const conclusion = bad?.[1] ?? "success";
    return {
      id: index + 1,
      commit: commits[index].oid,
      status: "completed",
      conclusion,
      ...states[index],
      jobs: [...jobs, ["gate", conclusion] as const]
        .filter(([, result]) => result !== undefined)
        .map(([name, result]) =>
          result === "in_progress"
            ? { name, status: result, conclusion: null }
            : { name, status: "completed", conclusion: result! },
        ),
    };
  });
  return github;
}
const reason = (github: GitHubStandIn, since?: string, text = workflow) =>
  uncheckedReason(github.merges[0].oid, since, text, github.run);
const failed = (job: string, commit: number, result: string) =>
  `the job \`${job}\` of \`check\` did not pass on ${oid(commit).slice(0, 8)} (\`${result}\`), and has not passed on \`main\` since`;

const all = { Server: "success", Android: "success" };
const none = { Server: "skipped", Android: "skipped" };

test("a commit counts as checked when the newest result of every job passed", () => {
  expect(reason(main([all]))).toBeUndefined();
  expect(reason(main([none, { ...none, Server: "success" }, all]))).toBeUndefined();
  expect(reason(main([all, { ...all, Server: "failure" }]))).toBeUndefined();
});

test.each(["failure", "cancelled", "timed_out", "in_progress"])(
  "a job that ended as %s counts until it passes on main, whatever later commits skip",
  (result) => {
    const broken = { ...all, Server: result };
    expect(reason(main([none, none, broken, all]))).toBe(failed("Server", 2, result));
    expect(reason(main([{ ...none, Android: "success" }, broken]))).toBe(
      failed("Server", 1, result),
    );
    expect(reason(main([none, { ...none, Server: "success" }, broken]))).toBeUndefined();
  },
);

test("a re-run that passes settles the job", () => {
  const github = main([none, { ...all, Server: "failure" }]);
  expect(reason(github)).toBe(failed("Server", 1, "failure"));
  github.runs[1] = { ...github.runs[1], ...main([all]).runs[0], id: 2, commit: oid(1) };
  expect(reason(github)).toBeUndefined();
  expect(github.calls.flat()).toContain(
    "repos/{owner}/{repo}/actions/runs/2/jobs?filter=latest&per_page=100",
  );
});

test("only the jobs of the workflow on the commit count, by their names there", () => {
  const renamed = workflow.replace("name: Server", "name: Tests");
  const before = { Android: "success", Server: "failure", Removed: "failure" };
  const after = { Android: "success", Tests: "success" };
  expect(
    reason(main([{ Android: "skipped", Tests: "skipped" }, after, before]), undefined, renamed),
  ).toBeUndefined();
});

test("a job skipped because the choice of jobs itself failed was not left out", () => {
  for (const [Find, state] of [
    ["failure", {}],
    ["cancelled", {}],
    [undefined, { conclusion: "cancelled" }],
  ] as const)
    for (const Server of ["skipped", undefined])
      expect(reason(main([none, { Find, Server, Android: Server }, all], { 1: state }))).toBe(
        failed("Server", 2, state.conclusion ?? Find!),
      );
});

const chained = workflow.replace(
  "  gate:",
  `  bundle: { name: Bundle, needs: changes }
  install: { name: Install, needs: [changes, bundle] }
  start: { name: Start, needs: install }
  gate:`,
);
const passed = { ...all, Bundle: "success", Install: "success", Start: "success" };
const leftOutChain = { Bundle: "skipped", Install: "skipped", Start: "skipped" };

test("a job counts as left out on purpose when the jobs it needs were, though another job failed", () => {
  const broken = { ...all, ...leftOutChain, Server: "failure" };
  const green = { ...all, ...leftOutChain };
  expect(reason(main([green, broken, passed]), undefined, chained)).toBeUndefined();
});

test.each(["failure", "cancelled", "timed_out", undefined])(
  "a job skipped below one that ended as %s was not left out, however far below",
  (result) => {
    for (const [job, results] of [
      ["Install", { Bundle: result }],
      ["Start", { Bundle: "success", Install: result }],
    ] as const) {
      const broken = { ...all, ...leftOutChain, Server: "failure", ...results };
      const settled = {
        ...all,
        ...leftOutChain,
        Bundle: "success",
        ...(job === "Start" && { Install: "success" }),
      };
      expect(reason(main([settled, broken, passed]), undefined, chained)).toBe(
        failed(job, 2, "failure"),
      );
    }
    const broken = { ...all, ...leftOutChain, Server: "failure", Bundle: result };
    const settled = { ...all, Bundle: "success", Install: "success", Start: "skipped" };
    expect(reason(main([settled, broken, passed]), undefined, chained)).toBe(
      failed("Start", 2, "failure"),
    );
  },
);

test("a run that has not listed all its jobs yet counts as unfinished", () => {
  const github = main([{ Find: "in_progress" }, all], {
    0: { status: "in_progress", conclusion: null },
  });
  expect(reason(github)).toBe(failed("Find", 2, "in_progress"));
});

test("commits up to the newest nightly count as checked", () => {
  const github = main([none, none, { ...all, Server: "failure" }]);
  github.publish("v" + nightly, oid(1));
  expect(reason(github, nightly)).toBeUndefined();
  github.tags.set("v" + nightly, oid(2));
  expect(reason(github, nightly)).toBeUndefined();
  const between = main([none, { ...none, Server: "failure" }, all]);
  between.publish("v" + nightly, oid(1));
  expect(reason(between, nightly)).toBe(failed("Server", 2, "failure"));
});

test("a job without a result on the newest 100 commits does not count as passed", () => {
  const unknown = "the job `Server` of `check` has no result on the newest 100 commits of `main`";
  const history = (length: number) => [...Array.from({ length }, () => none), all];
  expect(reason(main(history(99)))).toBeUndefined();
  expect(reason(main(history(100)))).toBe(unknown);
  const paused = main(history(101));
  paused.publish("v" + nightly, oid(1));
  expect(reason(paused, nightly)).toBe(unknown);
  expect(reason(main([none]))).toBe(unknown);
});

test("a commit without a run of its own, or with a newer run that failed, is not checked", () => {
  const github = main([all, all]);
  const [run] = github.runs;
  github.runs = [github.runs[1]];
  expect(reason(github)).toContain("has not run on this commit");
  github.runs = [{ ...run, ...main([{ ...all, Server: "failure" }]).runs[0], commit: oid(2) }];
  github.publish("v" + nightly, oid(2));
  expect(reason(github, nightly)).toContain("has not passed on this commit");
});

test("a list of jobs that GitHub cut short stops the run", () => {
  const github = main([all]);
  const run: typeof github.run = (command, args, options) => {
    const reply = github.run(command, args, options);
    return args.some((arg) => arg.includes("/jobs?"))
      ? { ...reply, stdout: Buffer.from('{"total":101,"jobs":[]}') }
      : reply;
  };
  expect(() => uncheckedReason(oid(1), undefined, workflow, run)).toThrow("every job");
});

test("the jobs of the real workflow are found, without the two rehearsals that main never runs", () => {
  const text = readFileSync(".github/workflows/check.yml", "utf8");
  const { jobs } = load(text) as { jobs: Record<string, { name?: string }> };
  const results = Object.fromEntries(
    Object.entries(jobs).map(([key, { name }]) => [
      name ?? key,
      name?.startsWith("Release rehearsal") ? "skipped" : "success",
    ]),
  );
  expect(Object.values(results).filter((result) => result === "skipped")).toHaveLength(2);
  expect(reason(main([results]), undefined, text)).toBeUndefined();
  expect(reason(main([{ ...results, "Android: release build": "skipped" }]), undefined, text)).toBe(
    "the job `Android: release build` of `check` has no result on the newest 100 commits of `main`",
  );
});
