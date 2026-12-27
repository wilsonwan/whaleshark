import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import {
  account,
  answer,
  comment,
  detail as pullDetail,
  pull,
  threads,
} from "./forge-read-test-support.ts";
import {
  check,
  detail,
  job,
  jobs,
  list,
  page,
  path,
  run,
  runPath,
  runs,
  step,
} from "./forge-runs-test-support.ts";
import { token } from "./forge-test-support.ts";
import { none, prepare, pulls, sha } from "./pull-request-test-support.ts";
import {
  addProject,
  connect,
  dataDir,
  refusal,
  start,
  startSession,
  stop,
  useSessionServers,
} from "./test-session-server.ts";

useSessionServers();
vi.setConfig({ testTimeout: 60000 });

test("a pull filter pages past unrelated runs and only infers a match from the same fork and commit", async () => {
  const { gh, env } = prepare();
  const fork = { full_name: "bay/widget" };
  const empty = { ...run, pull_requests: [], head_repository: fork };
  const query = (page: number) => runs + "?per_page=3&page=" + page + "&branch=topic";
  gh.answer(none, {
    user: account,
    [pulls + "/7"]: { json: { number: 7, head: { ref: "topic", repo: fork, sha } } },
    [pulls + "?state=open&head=bay%3Atopic"]: { json: [{ number: 7, head: { sha } }] },
    [query(1)]: list(
      [
        { ...empty, pull_requests: [{ number: 8 }] },
        { ...empty, id: 98, head_repository: { full_name: "other/widget" } },
        { ...empty, id: 99, head_sha: "b".repeat(40) },
      ],
      5,
    ),
    [query(2)]: list(
      [
        empty,
        {
          ...run,
          id: 100,
          pull_requests: [
            ...Array.from({ length: 10 }, (_, i) => ({ number: 8 + i })),
            { number: 7 },
          ],
        },
      ],
      5,
    ),
  });
  await start("sessions", env);
  const peer = await connect();
  const params = {
    target: { project: await addProject(peer) },
    filter: { pullRequest: 7 },
    limit: 3,
  };
  const first = await peer.client.call("forge.runs", params);
  expect(first).toMatchObject({ items: [], unreadable: 0, next: expect.any(String) });
  const second = await peer.client.call("forge.runs", { ...params, cursor: first.next! });
  expect(second.items.map((item) => item.id)).toEqual(["97", "100"]);
  expect(second.next).toBeNull();
});

test("a project and a detached session share a run, its check and a filtered list over the socket", async () => {
  const { gh, env, run: git } = prepare();
  const head = (ref: string) => ({ json: { number: 42, head: { ref } } });
  const query = runs + "?per_page=1&page=1&branch=-%7Bbranch%7D%26%23";
  const checkPath = path + "/commits/" + sha + "/check-runs?per_page=100&page=1";
  gh.answer(none, {
    user: account,
    [pulls + "/42"]: [head("-{branch}&#"), head("moved")],
    [query]: list([{ ...run, display_title: token }], 2),
    ...detail,
    [jobs + 1]: page([{ ...job, name: "job" + token, steps: [{ ...step, name: token }] }]),
    Pull: pullDetail(pull),
    Threads: threads(),
    Bodies: answer({ nodes: [comment] }),
    [checkPath]: { json: { total_count: 1, check_runs: [check] } },
  });
  const server = await start("sessions", env);
  const peer = await connect();
  const { client } = peer;
  const project = await addProject(peer);
  const target = { project };
  const session = await startSession(peer, "fake", project);
  git("switch", "--detach");
  for (const call of [
    client.call("forge.run", { target: { project: "missing" }, run: "01" }),
    client.call("forge.runs", { target, filter: { branch: "ab\0" } }),
    client.call("forge.runs", { target, filter: { branch: "topic", pullRequest: 42 } }),
  ])
    expect((await refusal(call)).code).toBe("invalid_params");
  expect(gh.calls()).toEqual([]);
  const params = { target, filter: { pullRequest: 42 }, limit: 1 };
  const first = await client.call("forge.runs", params);
  expect(first.repository).toEqual({ forge: "github", owner: "acme", name: "widget" });
  expect(first.items[0]!.title).toBe("***");
  expect(first.next).toBeTruthy();
  expect(await client.call("forge.runs", { ...params, target: { session } })).toEqual(first);
  expect(await refusal(client.call("forge.runs", { ...params, cursor: first.next! }))).toEqual({
    code: "invalid_params",
    message: "This list changed. Load it again from the start.",
  });
  expect(gh.api().map((call) => call.args[1])).toEqual([
    "user",
    pulls + "/42",
    query,
    pulls + "/42",
  ]);
  const full = await client.call("forge.pullRequest", { target, number: 42 });
  const link = full.pullRequest.checks.items[0]!;
  expect(link).toMatchObject({ state: "failed", run: "97", job: "23" });
  const result = await client.call("forge.run", { target: { session }, run: link.run! });
  expect(result.run.jobs[0]).toMatchObject({
    id: link.job,
    name: "job***",
    steps: [{ name: "***" }],
  });
  expect(await client.call("forge.run", { target, run: "97" })).toEqual(result);
  expect(
    gh
      .api()
      .slice(-3)
      .map((call) => call.args[1]),
  ).toEqual([runPath, path, jobs + 1]);
  await stop(server);
  expect(
    JSON.stringify([first, result, full, server.stdout(), server.stderr(), gh.calls()]).includes(
      token,
    ),
  ).toBe(false);
  for (const file of readdirSync(dataDir, { recursive: true, withFileTypes: true })) {
    expect(file.name.includes(token)).toBe(false);
    if (file.isFile())
      expect(readFileSync(join(file.parentPath, file.name)).includes(token)).toBe(false);
  }
});

test("an ambiguous fork run is not attributed to either pull", async () => {
  const { gh, env } = prepare();
  const repo = { full_name: "bay/widget" };
  const head = { ref: "topic", repo, sha };
  const a = { number: 7, head, base: { ref: "main" } };
  const b = { number: 8, head, base: { ref: "release" } };
  gh.answer(none, {
    user: account,
    [pulls + "/7"]: { json: a },
    [pulls + "/8"]: { json: b },
    [pulls + "?state=open&head=bay%3Atopic"]: { json: [a, b] },
    [runs + "?per_page=30&page=1&branch=topic"]: list([
      { ...run, head_repository: repo, pull_requests: [] },
    ]),
  });
  await start("sessions", env);
  const peer = await connect();
  const target = { project: await addProject(peer) };
  for (const pullRequest of [7, 8]) {
    const result = await peer.client.call("forge.runs", { target, filter: { pullRequest } });
    expect(result.items).toEqual([]);
  }
});

test("a pull filter counts only matching runs across pages", async () => {
  const { gh, env } = prepare();
  const match = { ...run, pull_requests: [{ number: 7 }] };
  gh.answer(none, {
    user: account,
    [pulls + "/7"]: { json: { number: 7, head: { ref: "topic" } } },
    [runs + "?per_page=2&page=1&branch=topic"]: list([run, match], 4),
    [runs + "?per_page=2&page=2&branch=topic"]: list([run, { ...match, id: 101 }], 4),
  });
  await start("sessions", env);
  const peer = await connect();
  const params = {
    target: { project: await addProject(peer) },
    filter: { pullRequest: 7 },
    limit: 2,
  };
  const first = await peer.client.call("forge.runs", params);
  expect(first.total).toBe(1);
  const last = await peer.client.call("forge.runs", { ...params, cursor: first.next! });
  expect(last).toMatchObject({ total: 2, next: null });
});
