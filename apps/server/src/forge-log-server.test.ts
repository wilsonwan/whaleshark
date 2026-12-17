import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import { account } from "./forge-read-test-support.ts";
import { job, path } from "./forge-runs-test-support.ts";
import { token } from "./forge-test-support.ts";
import { none, prepare } from "./pull-request-test-support.ts";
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
const endpoint = path + "/actions/jobs/23";
const log = endpoint + "/logs";
const metadata = { json: job };
const success = { status: 200, stdout: "first\nerror: \x1b[33m" + token + "\x1b[0m\r\nend" };
const folder = () => join(dataDir, "cache", "forge-logs");
const files = () => readdirSync(folder());
const range = { job: "23", from: -2, count: 2 };

test("project and detached session share the tail over the socket, the end is never stored, and refresh and restart download afresh", async () => {
  const { gh, env, run } = prepare();
  gh.answer(none, { user: account, [endpoint]: metadata, [log]: { ...success, wait: "file" } });
  const server = await start("sessions", env);
  const peer = await connect();
  const other = await connect();
  const project = await addProject(peer);
  const target = { project };
  const session = await startSession(peer, "fake", project);
  run("switch", "--detach");
  for (const call of [
    peer.client.call("forge.log", { ...range, target, job: "0" }),
    peer.client.call("forge.log", { ...range, target, from: 0 }),
    peer.client.call("forge.logSearch", { target, job: "23", text: "x\0" }),
  ])
    expect((await refusal(call)).code).toBe("invalid_params");
  expect(gh.calls()).toEqual([]);
  const read = (refresh = false) => peer.client.call("forge.log", { target, ...range, refresh });
  const pending = read();
  const search = other.client.call("forge.logSearch", {
    target: { session },
    job: "23",
    text: "ERROR: ***",
  });
  await gh.waitFor(3);
  gh.release();
  expect(await search).toEqual({ matches: [2], more: false });
  const result = await pending;
  expect(result).toEqual({
    lines: [
      { line: 2, time: null, text: "error: ***", cut: false },
      { line: 3, time: null, text: "end", cut: false },
    ],
    total: 3,
    dropped: 0,
    complete: true,
    more: false,
  });
  expect(await read()).toEqual(result);
  expect(gh.api().map((call) => call.args[1])).toEqual(["user", endpoint, log]);
  expect(files()).toHaveLength(1);
  const first = files()[0]!;
  expect(statSync(folder()).mode & 0o777).toBe(0o700);
  expect(statSync(join(folder(), first)).mode & 0o777).toBe(0o600);
  gh.answer(none, { user: account, [endpoint]: metadata, [log]: { status: 200, stdout: "new" } });
  expect((await read(true)).lines[0]?.text).toBe("new");
  expect(files()).toHaveLength(1);
  expect(files()).not.toContain(first);
  const ending = [
    "##[group]Run tests",
    "FAIL \x1b[31msrc/upload/queue.test.ts\x1b[0m " + token,
    "expected 3 requests, got 4",
    "##[endgroup]",
    "##[error]Process completed with exit code 1.",
    "Post job cleanup.",
  ].join("\n");
  gh.answer(none, { user: account, [endpoint]: metadata, [log]: { status: 200, stdout: ending } });
  expect((await refusal(peer.client.call("forge.logEnd", { target, job: "0" }))).code).toBe(
    "invalid_params",
  );
  expect(await peer.client.call("forge.logEnd", { target, job: "23" })).toEqual({
    lines: [
      { line: 2, time: null, text: "FAIL src/upload/queue.test.ts ***", cut: false },
      { line: 3, time: null, text: "expected 3 requests, got 4", cut: false },
      { line: 5, time: null, text: "##[error]Process completed with exit code 1.", cut: false },
    ],
    total: 6,
  });
  expect(files()).toHaveLength(1);
  gh.answer(none, { user: account, [endpoint]: metadata, [log]: { status: 200, stdout: "new" } });
  await stop(server);
  const output = server.stdout() + server.stderr();
  for (const privateText of [
    token,
    "ERROR: ***",
    first,
    log,
    "error: ***",
    "queue.test.ts",
    "expected 3 requests",
  ])
    expect(output.includes(privateText)).toBe(false);
  for (const file of readdirSync(dataDir, { recursive: true, withFileTypes: true })) {
    expect(file.name.includes(token)).toBe(false);
    if (file.isFile()) {
      const content = readFileSync(join(file.parentPath, file.name));
      expect(content.includes(token)).toBe(false);
      expect(content.includes("expected 3 requests")).toBe(false);
    }
  }
  await start("sessions", env);
  expect(files()).toEqual([]);
  const next = await connect();
  expect(await next.client.call("forge.logSearch", { target, job: "23", text: "new" })).toEqual({
    matches: [1],
    more: false,
  });
  expect(gh.api().filter((call) => call.args[1] === log)).toHaveLength(4);
});

test("a disconnect removes a stalled partial file and its process group", async () => {
  const { gh, env } = prepare();
  gh.answer(none, {
    user: account,
    [endpoint]: metadata,
    [log]: { ...success, wait: "forever", child: true },
  });
  await start("sessions", env);
  const peer = await connect();
  const target = { project: await addProject(peer) };
  const pending = peer.client.call("forge.log", { target, ...range }).catch(() => undefined);
  await vi.waitFor(() => expect(statSync(join(folder(), files()[0]!)).size).toBeGreaterThan(0), {
    timeout: 10000,
  });
  const pids = [
    gh.api().at(-1)!.pid,
    Number(readFileSync(join(gh.env.GH_CONFIG_DIR, "child"), "utf8")),
  ];
  peer.close();
  await pending;
  await vi.waitFor(
    () => {
      expect(files()).toEqual([]);
      for (const pid of pids) expect(existsSync("/proc/" + pid)).toBe(false);
    },
    { timeout: 10000 },
  );
});
