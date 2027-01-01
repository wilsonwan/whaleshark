import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { agentLaunchFeature, methods, usualCommands } from "@whaleshark/protocol";
import { expect, test, vi } from "vite-plus/test";
import { AgentLaunches } from "./agent-launch.ts";
import { plainText } from "./clean-text.ts";
import { programs } from "./program.ts";
import { setupOffer, setupProgram } from "./agent-setup/commands.ts";
import { agents, builtInAgents } from "./agents.ts";
import {
  connect,
  home,
  known,
  refusal,
  start,
  startSession,
  stop,
  timeline,
  turn,
  useSessionServers,
} from "./test-session-server.ts";

useSessionServers();

test("only built-ins accept local programs and literal arguments within the launch limits", () => {
  expect(Object.keys(usualCommands)).toEqual(agents.map((a) => a.id));
  const valid = (command: string | null, args: string[] = [], agent = "pi") =>
    methods["agents.setLaunch"].params.safeParse({ agent, command, args }).success;
  for (const bad of [
    "",
    " ",
    "..",
    "./my-agent",
    "bin/agent",
    "C:relative",
    "//host/share",
    "\\\\host\\share",
    "a\nb",
    "a".repeat(4097),
  ])
    expect(valid(bad)).toBe(false);
  expect(valid("agent", [], "other")).toBe(false);
  expect(valid("C:\\tools\\agent.exe", Array<string>(64).fill("a".repeat(4096)))).toBe(true);
  expect(valid(null, Array<string>(65).fill(""))).toBe(false);
  expect(valid(null, ["a\u200b"])).toBe(false);
});

function install() {
  const bin = join(home, ".local", "bin");
  mkdirSync(bin, { recursive: true });
  const log = join(home, "calls");
  const wrapper = join(bin, "local build");
  const standIn = new URL("./codex-stand-in.ts", import.meta.url).href;
  for (const command of [wrapper, join(bin, "codex")]) {
    writeFileSync(
      command,
      `#!${process.execPath}
const { appendFileSync } = require("node:fs");
appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(1)) + "\\n");
process.argv.splice(2, ${command === wrapper ? 3 : 0}, "0.177.1", "0", "--");
import(${JSON.stringify(standIn)});
`,
      { mode: 0o700 },
    );
  }
  const calls = () =>
    readFileSync(log, "utf8")
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line) as string[]);
  return { calls, wrapper, bin };
}

test("every built-in uses its override to sign in and keeps its own required flags", () => {
  const { wrapper, bin } = install();
  const overrides = new AgentLaunches(home);
  const env = { HOME: home, PATH: bin };
  const args = ["a b", "'quoted'", "$HOME"];
  for (const { id } of agents) overrides.set(id, { command: wrapper, args }, programs);
  const restored = new AgentLaunches(home);
  const configured = builtInAgents(restored);
  for (const adapter of configured) {
    const signIn = adapter.setup!.signIn!;
    const provider = signIn.args.includes("{provider}") ? "studio" : undefined;
    const login = setupProgram(
      adapter,
      { agent: adapter.id, action: "signIn", provider },
      env,
      "signed-out",
    );
    expect(login.command).toBe(wrapper);
    expect(login.args).toEqual([
      ...args,
      ...signIn.args.map((arg) => (arg === "{provider}" ? "studio" : arg)),
    ]);
    expect(adapter.setup?.install).toBeUndefined();
  }
  restored.set("codex", { command: null, args: [] }, programs);
  expect(new AgentLaunches(home).get("pi")).toEqual({ command: wrapper, args });
  const codex = configured.find((a) => a.id === "codex")!;
  expect(codex.setup?.install).toBeDefined();
  const long = "x".repeat(4096);
  restored.set("codex", { command: wrapper, args: [long] }, programs);
  expect(setupOffer(codex.setup!, env, "signed-out").signIn?.command).toMatch(
    /login --device-auth$/,
  );
  expect(setupProgram(codex, { agent: "codex", action: "signIn" }, env, "signed-out").args).toEqual(
    [long, "login", "--device-auth"],
  );
});

test("status checks run the specified executable until reset", async () => {
  const { wrapper, calls, bin } = install();
  const env = { HOME: home, PATH: bin };
  const args = ["a b", "'quoted'", "$HOME"];
  const restored = new AgentLaunches(home);
  restored.set("codex", { command: wrapper, args }, programs);
  const codex = builtInAgents(restored).find((a) => a.id === "codex")!;
  const check = () => codex.check({ env, clean: plainText, signal: new AbortController().signal });
  expect((await check()).state).toBe("ready");
  expect(calls()).toContainEqual([wrapper, ...args, "login", "status"]);
  restored.set("codex", { command: "not-installed", args: [] }, programs);
  expect(await check()).toMatchObject({
    state: "missing",
    message: expect.stringContaining("Advanced"),
  });
  restored.set("codex", { command: null, args: [] }, programs);
  expect((await check()).state).toBe("ready");
  expect(calls()).toContainEqual([join(bin, "codex"), "--version"]);
});

test("a selected program survives restart and model edits, changes between turns and never falls back until reset", async () => {
  const { bin, calls, wrapper } = install();
  const shell = join(home, "login-shell");
  writeFileSync(shell, '#!/bin/sh\nPATH="$HOME/.local/bin:/usr/bin:/bin" exec /bin/sh -c "$3"\n', {
    mode: 0o700,
  });
  const env = { SHELL: shell };
  const first = await start("production", env);
  const one = await connect();
  const agent = "codex";
  const params = { agent, command: wrapper, args: ["a b", "'quoted'", "$HOME"] };
  const initial = { command: null, args: [] };
  expect(await one.client.call("agents.setLaunch", params)).toEqual({
    command: wrapper,
    args: params.args,
  });
  const older = await connect(undefined, agentLaunchFeature);
  expect(await refusal(older.client.call("agents.getLaunch", { agent }))).toMatchObject({
    code: "unsupported",
  });
  await older.client.call("settings.update", {
    agentPreferences: { codex: { hidden: ["another"] } },
  });
  await stop(first);
  await start("production", env);
  const peer = await connect();
  const status = async () =>
    (await peer.client.call("agents.list", {})).agents.find((a) => a.id === agent);
  expect(await peer.client.call("agents.getLaunch", { agent })).toEqual({
    command: wrapper,
    args: params.args,
  });
  expect(await peer.client.call("agents.getLaunch", { agent: "pi" })).toEqual(initial);
  expect(await status()).toMatchObject({ state: "ready", setup: { install: null } });
  expect(calls()).toContainEqual([wrapper, ...params.args, "--version"]);
  expect(calls()).toContainEqual([wrapper, ...params.args, "login", "status"]);
  const session = await startSession(peer, agent);
  const active = turn(peer, session, "usage-switch");
  await vi.waitFor(
    async () =>
      expect(known(await timeline(peer, session))).toContainEqual(
        expect.objectContaining({ text: "First call" }),
      ),
    { timeout: 10000 },
  );
  expect(calls()).toContainEqual([wrapper, ...params.args, "app-server", "--listen", "stdio://"]);
  const args = ["next", "", "  "];
  await peer.client.call("agents.setLaunch", { agent, command: "local build", args });
  writeFileSync(join(home, ".codex-stand-in", "release"), "");
  expect(await active).toBe("done");
  expect(await turn(peer, session, "usage")).toBe("done");
  expect(calls()).toContainEqual([wrapper, ...args, "app-server", "--listen", "stdio://"]);
  await peer.client.call("agents.setLaunch", { agent, command: join(home, "absent"), args: [] });
  expect(await status()).toMatchObject({
    state: "missing",
    message: expect.stringContaining("Advanced"),
  });
  expect(await peer.client.call("agents.setLaunch", { agent, ...initial })).toEqual(initial);
  expect(await status()).toMatchObject({ state: "ready" });
  expect(calls()).toContainEqual([join(bin, "codex"), "--version"]);
}, 60000);
