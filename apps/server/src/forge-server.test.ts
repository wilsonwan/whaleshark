import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { methods } from "@whaleshark/protocol";
import { expect, test } from "vite-plus/test";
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
      "GitHub is not signed in on this machine. Run gh auth login in a terminal on it, then try again.",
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
      "The GitHub CLI (gh) is not installed on this machine, or is not on the PATH the server gives agents. Install it and run gh auth login.",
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
