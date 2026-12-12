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
  withHeldCalls,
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

test("invalid run cursors request a restart before any forge call", async () => {
  const { gh, env } = prepare();
  await start("sessions", env);
  const peer = await connect();
  const target = { project: await addProject(peer) };
  for (const cursor of ["x".repeat(513), "", "a\0b"]) {
    const result = await refusal(
      peer.client.call("forge.runs", { target, filter: { pullRequest: 42 }, cursor }),
    );
    expect(gh.calls()).toEqual([]);
    expect(result).toEqual({
      code: "invalid_params",
      message: "This list changed. Load it again from the start.",
    });
  }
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

test("clients share a run and refresh it until a rate limit blocks even cached results", async () => {
  const { gh, env } = prepare();
  gh.answer({}, { user: account, ...detail, [runPath]: { json: run, wait: "file" } });
  await start("sessions", env);
  const peer = await connect();
  const second = await connect();
  const target = { project: await addProject(peer) };
  const read = (refresh = false) => peer.client.call("forge.run", { target, run: "97", refresh });
  const a = read();
  const b = second.client.call("forge.run", { target, run: "97" });
  await withHeldCalls(gh, () => gh.waitFor(2));
  expect(await a).toEqual(await b);
  expect(gh.api()).toHaveLength(4);
  gh.answer({}, { user: account, ...detail, [jobs + 1]: page([]) });
  expect((await read()).run.jobs).toHaveLength(1);
  expect((await read(true)).run.jobs).toEqual([]);
  expect(gh.api()).toHaveLength(8);
  gh.answer({ status: 403, code: 1, headers: { "X-RateLimit-Remaining": "0" } });
  expect((await refusal(peer.client.call("forge.runs", { target }))).code).toBe(
    "forge_rate_limited",
  );
  for (const refresh of [false, true])
    expect((await refusal(read(refresh))).code).toBe("forge_rate_limited");
  expect(gh.api()).toHaveLength(9);
});

test("changing accounts invalidates a run list in flight", async () => {
  const { gh, env } = prepare();
  const endpoint = runs + "?per_page=30&page=1";
  gh.answer(
    {},
    {
      user: [account, { json: { login: "next" } }],
      [endpoint]: [{ ...list([run]), wait: "file" }, list([])],
    },
  );
  await start("sessions", env);
  const peer = await connect();
  const second = await connect();
  const target = { project: await addProject(peer) };
  const pending = peer.client.call("forge.runs", { target });
  await withHeldCalls(gh, async () => {
    await gh.waitFor(2);
    await second.client.call("forge.account", { forge: "github", refresh: true });
  });
  expect((await pending).items).toEqual([]);
  expect(gh.api().map((call) => call.args[1])).toEqual(["user", endpoint, "user", endpoint]);
});
