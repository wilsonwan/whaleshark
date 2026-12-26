import { check, job, path, detail as runDetail } from "../apps/server/src/forge-runs-test-support";
import { expect, test } from "vite-plus/test";
import {
  account,
  threads,
  comment,
  detail,
  issue,
  pull,
  search,
  answer,
} from "../apps/server/src/forge-read-test-support";
import {
  none,
  prepare,
  pull as currentPull,
  pulls,
  sha,
} from "../apps/server/src/pull-request-test-support";
import {
  addProject,
  connect,
  root,
  socketPath,
  start,
  useSessionServers,
} from "../apps/server/src/test-session-server";
import { connectDesktop, live } from "./desktop-support";

useSessionServers();
test("the desktop reads lists and issue pages through the project server", async () => {
  const { env, gh, run } = prepare();
  gh.answer(none, {
    user: account,
    Search: [search([pull]), search([])],
    Issue: detail(issue),
    Comments: detail(issue),
    Bodies: answer({ nodes: [comment] }),
  });
  await start("sessions", { ...env, TMPDIR: root, WHALESHARK_TERMINAL_HOST: "detached" });
  const project = await addProject(await connect());
  const desktop = connectDesktop(socketPath);
  try {
    await live(desktop);
    const forge = desktop.source.forge(project);
    const list = await forge.pullRequests({ limit: 30 });
    const [, major, minor] = /git version (\d+)\.(\d+)/.exec(run("--version")) ?? [];
    if (Number(major) < 2 || (Number(major) === 2 && Number(minor) < 34)) {
      expect(list).toMatchObject({ ok: false, failure: { code: "git_unavailable" } });
      return;
    }
    expect(list).toMatchObject({ ok: true, value: { items: [{ number: 42, head: "topic" }] } });
    expect(await forge.pullRequests({ filter: { query: "is:private" } })).toMatchObject({
      ok: true,
      value: { items: [] },
    });
    const opened = await forge.issue({ number: 42 });
    if (!opened.ok) throw Error(opened.failure.message);
    const { commentPage } = opened.value.issue;
    expect(commentPage.next).toBeTruthy();
    expect(await forge.comments({ number: 42, cursor: commentPage.next! })).toMatchObject({
      ok: true,
      value: { items: [{ body: comment.body }] },
    });
  } finally {
    desktop.close();
  }
}, 60000);

test("the desktop follows a failed check from a pull request to the job log and searches it", async () => {
  const { env, gh, run } = prepare();
  const endpoint = path + "/actions/jobs/23";
  const since = "d".repeat(40);
  const blob = "e".repeat(40);
  gh.answer(none, {
    user: account,
    Pull: detail(pull),
    Threads: threads(),
    Bodies: answer({ nodes: [comment] }),
    [path + "/commits/" + sha + "/check-runs?per_page=100&page=1"]: {
      json: { total_count: 1, check_runs: [check] },
    },
    [pulls + "/42"]: { json: currentPull },
    [path + "/compare/" + since + "..." + sha]: {
      json: {
        status: "ahead",
        files: [
          {
            filename: "read me",
            status: "modified",
            additions: 1,
            deletions: 1,
            patch: "@@ -1 +1 @@\n-hi\n+hello",
          },
        ],
      },
    },
    ChangedFiles: detail({ ...pull, changedFiles: 1 }),
    [pulls + "/42/files?per_page=100&page=1"]: {
      json: [
        {
          filename: "read me",
          sha: blob,
          status: "added",
          additions: 1,
          deletions: 0,
          patch: "@@ -0,0 +1 @@\n+hello",
        },
      ],
    },
    ...runDetail,
    [endpoint]: { json: job },
    [endpoint + "/logs"]: { status: 200, stdout: "start\nfailed here\nend" },
  });
  await start("sessions", { ...env, TMPDIR: root, WHALESHARK_TERMINAL_HOST: "detached" });
  const project = await addProject(await connect());
  const desktop = connectDesktop(socketPath);
  try {
    await live(desktop);
    const forge = desktop.source.forge(project);
    const result = await forge.pullRequest({ number: 42 });
    const [, major, minor] = /git version (\d+)\.(\d+)/.exec(run("--version")) ?? [];
    if (Number(major) < 2 || (Number(major) === 2 && Number(minor) < 34)) {
      expect(result).toMatchObject({ ok: false, failure: { code: "git_unavailable" } });
      return;
    }
    if (!result.ok) throw Error(result.failure.message);
    const { checks, number } = result.value.pullRequest;
    const failed = checks.items.find((c) => c.state === "failed")!;
    expect(failed).toMatchObject({ run: "97", job: "23" });
    const { base, headCommit } = result.value.pullRequest;
    const comparison = { base, headCommit, repository: result.value.repository };
    const files = await forge.changedFiles({ number, comparison });
    if (!files.ok) throw Error(files.failure.message);
    expect(await forge.fileDiff({ number, path: files.value.items[0]!.path })).toMatchObject({
      value: { shown: true, diff: { hunks: [{ lines: [{ text: "hello" }] }] } },
    });
    expect(files.value.items[0]?.blob).toBe(blob);
    expect(await forge.fileDiff({ number, comparison, since, path: "read me" })).toMatchObject({
      value: { shown: true, diff: { hunks: [{ lines: [{ text: "hi" }, { text: "hello" }] }] } },
    });
    expect(await forge.run({ run: failed.run! })).toMatchObject({
      value: { run: { attempt: 2, jobs: [{ id: failed.job, steps: [{ name: "Compile" }] }] } },
    });
    expect(await forge.log({ job: failed.job!, from: -200, count: 200 })).toMatchObject({
      value: { total: 3, lines: [{ line: 1 }, { line: 2, text: "failed here" }, { line: 3 }] },
    });
    expect(await forge.logSearch({ job: failed.job!, text: "failed" })).toEqual({
      ok: true,
      value: { matches: [2], more: false },
    });
  } finally {
    desktop.close();
  }
}, 60000);
