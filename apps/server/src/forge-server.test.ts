import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { methods } from "@whaleshark/protocol";
import { expect, test, vi } from "vite-plus/test";
import { standIn, token } from "./forge-test-support.ts";
import {
  connect,
  dataDir,
  refusal,
  root,
  start,
  stop,
  useSessionServers,
} from "./test-session-server.ts";

useSessionServers();

test("two clients share the reading and can refresh it after signing out", async () => {
  const gh = standIn(root);
  gh.answer({ json: { login: "octocat" } });
  const server = await start("sessions", gh.env);
  const first = await connect();
  const second = await connect();
  const params = { forge: "github" } as const;
  const read = () => first.client.call("forge.account", params);
  const refresh = () => second.client.call("forge.account", { ...params, refresh: true });
  const before = await read();
  expect(before).toEqual({ state: "signed-in", login: "octocat" });
  gh.answer({ code: 4, stderr: "token <token>" });
  const after = await refresh();
  expect(after).toEqual({
    state: "signed-out",
    message:
      "GitHub is not signed in on this connection. Run gh auth login in a terminal on it, then try again.",
  });
  expect(await read()).toEqual(after);
  gh.answer({ code: 1, stderr: "error: token <token> offline" });
  const failure = await refusal(refresh());
  expect(failure).toEqual({ code: "forge_failed", message: "error: token *** offline" });
  expect(gh.api()).toHaveLength(3);
  await stop(server);
  const replies = JSON.stringify([before, after, failure, first.events, second.events]);
  for (const output of [replies, server.stdout(), server.stderr(), JSON.stringify(gh.calls())]) {
    expect(output.includes(token)).toBe(false);
  }
  for (const file of readdirSync(dataDir, { recursive: true, withFileTypes: true })) {
    expect(file.name.includes(token)).toBe(false);
    if (file.isFile())
      expect(readFileSync(join(file.parentPath, file.name)).includes(token)).toBe(false);
  }
});

test("a server without gh reports the installation instructions", async () => {
  const gh = standIn(root, false);
  await start("sessions", gh.env);
  const { client } = await connect();
  expect(await client.call("forge.account", { forge: "github" })).toEqual({
    state: "unavailable",
    message:
      "The GitHub CLI (gh) is not installed on this connection, or is not on the PATH the server gives agents. Install it and run gh auth login.",
  });
});

test("the protocol checks the forge, refresh flag and sign-in fields", () => {
  const { params, result } = methods["forge.account"];
  for (const value of [{}, { forge: "other" }, { forge: "github", refresh: 1 }])
    expect(params.safeParse(value).success).toBe(false);
  for (const value of [
    { state: "signed-in" },
    { state: "signed-out" },
    { state: "unavailable" },
    { state: "signed-in", login: "a".repeat(40) },
    { state: "signed-out", message: "🌊".repeat(501) },
  ])
    expect(result.safeParse(value).success).toBe(false);
  expect(result.safeParse({ state: "unavailable", message: "🌊".repeat(500) }).success).toBe(true);
});

test("account diagnostics use complete lines and omit authentication values", async () => {
  const gh = standIn(root);
  const server = await start("sessions", gh.env);
  const { client } = await connect();
  const values = [
    "testUrlPassword",
    "testTokenFragment",
    "YmFzaWNUZXN0",
    "testBearerValue",
    "testCustomValue",
    "testProxyValue",
  ];
  const lines = [
    "gh: https://ada:" + (values[0] + "@example.org").padEnd(16 * 1024),
    "gh: ghp_" + values[1]!.padEnd(16 * 1024),
    "gh: Authorization: Basic " + values[2],
    "gh: Authorization: Bearer\t" + values[3],
    "gh: aUtHoRiZaTiOn:\tCustom " + values[4],
    "gh: Proxy-Authorization: Digest username=" + values[5],
    "gh: Bearer\t" + values[3],
    "gh: Basic " + values[2],
    "gh: Authorization: Custom\n\t" + values[4],
  ];
  const replies = [];
  for (const stderr of lines) {
    gh.answer({ code: 1, stderr });
    replies.push(await refusal(client.call("forge.account", { forge: "github", refresh: true })));
  }
  await stop(server);
  const output = JSON.stringify([replies, server.stderr(), server.stdout(), gh.calls()]);
  expect(values.map((value) => output.includes(value))).toEqual(values.map(() => false));
  for (const reply of replies) expect(reply.code).toBe("forge_failed");
  expect(replies.slice(0, 2).map((reply) => reply.message)).toEqual(
    Array(2).fill("GitHub failed without giving a reason."),
  );
  for (const reply of replies.slice(2)) expect(reply.message.includes("***")).toBe(true);
});

test.each(["version", "api"])("server shutdown ends a pending gh %s call", async (stage) => {
  const gh = standIn(root);
  if (stage === "version") gh.answer({}, {}, { wait: "file", stdout: "gh version 2.45.0" });
  else gh.answer({ wait: "file", json: { login: "octocat" } });
  const server = await start("sessions", gh.env);
  const { client } = await connect();
  const result = client.call("forge.account", { forge: "github" }).catch(() => undefined);
  try {
    await vi.waitFor(() => expect(gh.calls()).toHaveLength(stage === "version" ? 1 : 2), {
      timeout: 10_000,
    });
    const pid = gh.calls().at(-1)!.pid;
    expect(existsSync("/proc/" + pid)).toBe(true);
    await stop(server);
    await result;
    await vi.waitFor(() => expect(existsSync("/proc/" + pid)).toBe(false));
  } finally {
    gh.release();
  }
});
