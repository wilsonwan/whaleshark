import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, expect, test, vi } from "vite-plus/test";
import {
  connect,
  dataDir,
  home,
  refusal,
  root,
  socketPath,
  start,
  startSession,
  stop,
  turn,
  useSessionServers,
  waitUntilGone,
} from "../test-session-server.ts";
import { connectProtocolClient, type ProtocolClient } from "../test-support.ts";
import { sinkVariable } from "../fake-tool-scripts.ts";
import { callsPerMinute } from "../tools/tokens.ts";
import { FakeSink } from "../tools/test-sink.ts";
import { firstTools } from "../tools/first-tools.ts";

vi.setConfig({ testTimeout: 30000 });
useSessionServers();

const marker = "0._-kelp" + randomUUID() + "a".repeat(20);
const install = { agent: "fake", action: "install" } as const;
const login = { agent: "fake", action: "signIn", provider: marker } as const;
function script(name: string, source: string) {
  writeFileSync(join(home, name), "#!/bin/bash\n" + source, { mode: 0o700 });
}

beforeEach(() => {
  const bin = join(home, "bin");
  mkdirSync(bin);
  symlinkSync("/bin/bash", join(bin, "bash"));
  symlinkSync("/usr/bin/stty", join(bin, "stty"));
});

function launch(extra: Record<string, string> = {}) {
  return start("agent-setup", {
    PATH: join(home, "bin"),
    TMPDIR: root,
    WHALESHARK_TERMINAL_HOST: "detached",
    WHALESHARK_TEST: marker,
    CLAUDE_CODE_SESSION_ID: marker,
    TEST_PASSWORD: marker,
    TOOLS_TOKEN: marker,
    ...extra,
  });
}

function output(peer: ProtocolClient) {
  return peer.events.flatMap((e) => (e.name === "agents.setupOutput" ? [e.data] : []));
}

async function finished(peer: ProtocolClient, id: string) {
  const e = await peer.waitForEvent(
    (e) =>
      e.name === "agents.setupChanged" && e.data.run.id === id && e.data.run.state !== "running",
  );
  if (e.name !== "agents.setupChanged") throw new Error("Expected a summary");
  expect(e.data.run).not.toHaveProperty("text");
  return e.data.run;
}

function noMarker() {
  for (const file of readdirSync(dataDir, { recursive: true, withFileTypes: true })) {
    if (file.isFile())
      expect(readFileSync(join(file.parentPath, file.name)).includes(marker)).toBe(false);
  }
}

test("setup keys reach the terminal as individual raw key sequences", async () => {
  writeFileSync(
    join(home, "agent"),
    `#!${process.execPath}
process.stdin.setRawMode(true);
console.log("ready");
process.stdin.on("data", chunk => process.stdout.write(chunk.toString("hex")));`,
    { mode: 0o700 },
  );
  await launch();
  const owner = await connect();
  const { run } = await owner.client.call("agents.setupStart", login);
  await owner.waitForEvent((e) => e.name === "agents.setupOutput" && e.data.text.includes("ready"));
  let expected = "ready\n";
  for (const [key, sequence] of [
    ["enter", "\r"],
    ["up", "\x1b[A"],
    ["down", "\x1b[B"],
  ] as const) {
    await owner.client.call("agents.setupInput", { run: run.id, key });
    expected += Buffer.from(sequence).toString("hex");
    await vi.waitFor(() =>
      expect(
        output(owner)
          .map((part) => part.text)
          .join(""),
      ).toBe(expected),
    );
  }
  await owner.client.call("agents.setupStop", { run: run.id });
  expect(await finished(owner, run.id)).toMatchObject({ state: "stopped" });
});

test("sign-in stays with its starter, submits one line and leaves no transcript", async () => {
  writeFileSync(
    join(home, "agent"),
    `#!${process.execPath}
const {env,stdin,stdout,argv}=process;
if(process.cwd()!==env.HOME||env.TERM!=="xterm-256color"||stdout.columns!==100||stdout.rows!==30)process.exit(2);
if(env.WHALESHARK_TEST||env.CLAUDE_CODE_SESSION_ID||env.TEST_PASSWORD||env.TOOLS_TOKEN)process.exit(3);
if(argv.length!==6||argv[2]!=="own"||argv[3]!=="login"||argv[5]!=="last")process.exit(4);
stdin.setRawMode(true);
console.log("visit https://example.org/"+argv[4]);
let line="";
stdin.on("data",part=>{
  line+=part;
  if(line.length>=argv[4].length+8)process.exit(line===argv[4]+"-answer\\r"?0:5);
});`,
    { mode: 0o700 },
  );
  const server = await launch();
  const owner = await connect();
  const other = await connectProtocolClient(socketPath);
  try {
    expect((await owner.client.call("agents.list", {})).agents[0]).toMatchObject({
      setup: { signIn: { command: "agent own login <provider> last", provider: true } },
      tools: true,
      capabilities: { steer: true },
    });
    const { run } = await owner.client.call("agents.setupStart", login);
    await owner.waitForEvent(
      (e) => e.name === "agents.setupOutput" && e.data.link === "https://example.org/" + marker,
    );
    await other.waitForEvent((e) => e.name === "agents.setupChanged");
    expect((await other.client.call("agents.setupRuns", {})).runs).toEqual([run]);
    for (const method of ["agents.setupInput", "agents.setupStop"] as const) {
      const params = { run: run.id, text: marker };
      expect(await refusal(other.client.call(method, params))).toMatchObject({
        code: "not_allowed",
      });
      expect(
        await refusal(owner.client.call(method, { ...params, run: randomUUID() })),
      ).toMatchObject({ code: "not_found" });
    }
    for (const text of ["", marker + "\n", "a".repeat(4097)]) {
      const error = await refusal(owner.client.call("agents.setupInput", { run: run.id, text }));
      expect(error.code).toBe("invalid_params");
      expect(error.message.includes(marker)).toBe(false);
    }
    await owner.client.call("agents.setupInput", { run: run.id, text: marker + "-answer" });
    expect(await finished(other, run.id)).toMatchObject({
      state: "succeeded",
      exitCode: 0,
      check: "ready",
    });
    await finished(owner, run.id);
    expect(
      output(owner)
        .map((e) => e.text)
        .join("")
        .includes("-answer"),
    ).toBe(false);
    expect(output(other)).toEqual([]);
    for (const method of ["agents.setupInput", "agents.setupStop"] as const)
      expect(await refusal(owner.client.call(method, { run: run.id, text: marker }))).toMatchObject(
        { code: "invalid_params" },
      );
    expect(JSON.stringify(other.events).includes(marker)).toBe(false);
    expect(JSON.stringify(await owner.client.call("agents.setupRuns", {})).includes(marker)).toBe(
      false,
    );
    noMarker();
    await stop(server);
    noMarker();
    expect((server.stderr() + server.stdout()).includes(marker)).toBe(false);
    expect(
      server
        .stderr()
        .split("\n")
        .filter((line) => line.includes(run.id)),
    ).toHaveLength(2);
  } finally {
    other.close();
  }
});

test("install shares output and terminal echo, a later client gets its tail and the fresh state", async () => {
  script(
    "install",
    `printf 'https://example.org/install\\n'
read -r line
[[ "$line" == "answer" ]] || exit 8
printf '#!/bin/bash\\nexit 0\\n' > agent`,
  );
  const server = await launch();
  const owner = await connect();
  const other = await connect();
  const { run } = await owner.client.call("agents.setupStart", install);
  await other.waitForEvent(
    (e) =>
      e.name === "agents.setupOutput" &&
      output(other)
        .map((piece) => piece.text)
        .join("")
        .endsWith("\n"),
  );
  const third = await connect();
  expect((await third.client.call("agents.setupRuns", {})).runs).toEqual([
    { ...run, text: "https://example.org/install\n" },
  ]);
  await owner.client.call("agents.setupInput", { run: run.id, text: "answer" });
  expect(await finished(third, run.id)).toMatchObject({
    state: "succeeded",
    check: "ready",
    exitCode: 0,
  });
  for (const client of [owner, other]) {
    await finished(client, run.id);
    expect(
      output(client)
        .map((e) => e.text)
        .join(""),
    ).toBe("https://example.org/install\nanswer\n");
    expect(output(client).every((e) => e.link === undefined)).toBe(true);
  }
  expect((await third.client.call("agents.setupRuns", {})).runs[0]).not.toHaveProperty("text");
  expect((await third.client.call("agents.list", {})).agents[0].state).toBe("ready");
  await stop(server);
});

test("an install continues after disconnect, unsuccessful exit stays missing", async () => {
  writeFileSync(
    join(home, "install"),
    `#!${process.execPath}
const fs=require("node:fs");
const watcher=fs.watch(".",()=>{if(fs.existsSync("finish"))process.exit(7)});
console.log("waiting");`,
    { mode: 0o700 },
  );
  const server = await launch();
  const owner = await connect();
  const other = await connect();
  const { run } = await owner.client.call("agents.setupStart", install);
  await other.waitForEvent((e) => e.name === "agents.setupOutput");
  owner.close();
  writeFileSync(join(home, "finish"), "");
  expect(await finished(other, run.id)).toMatchObject({
    state: "failed",
    exitCode: 7,
    check: "missing",
  });
  await stop(server);
});

test.each(["disconnect", "shutdown", "crash"])("sign-in stops on %s", async (mode) => {
  script(
    "agent",
    mode === "shutdown"
      ? 'trap "" TERM HUP; echo "$$"; exec /bin/sleep 90'
      : 'trap "exit 0" HUP\necho "$$"\nread -r answer',
  );
  const server = await launch();
  const owner = await connect();
  const observer = await connect();
  const { run } = await owner.client.call("agents.setupStart", login);
  await owner.waitForEvent((e) => e.name === "agents.setupOutput");
  const pid = Number(output(owner)[0].text);
  expect(pid).toBeGreaterThan(1);
  if (mode === "disconnect") {
    owner.close();
    expect(await finished(observer, run.id)).toMatchObject({ state: "stopped" });
    await stop(server);
  } else if (mode === "shutdown") await stop(server);
  else {
    server.child.kill("SIGKILL");
    await server.exited;
  }
  await waitUntilGone(pid);
  if (mode === "crash") {
    const next = await launch();
    expect(await (await connect()).client.call("agents.setupRuns", {})).toEqual({ runs: [] });
    await stop(next);
  }
});

test("the fake calls every tool during a turn without starting setup", async () => {
  script("agent", "exit 0");
  const sink = await FakeSink.open(join(root, "sink.sock"));
  try {
    const server = await launch({ [sinkVariable]: sink.path });
    const owner = await connect();
    const session = await startSession(owner);
    expect(await turn(owner, session, "tools-all")).toBe("done");
    for (const name of ["find_tools", ...firstTools().map((tool) => tool.name)]) {
      expect(name).not.toMatch(/setup/i);
      expect(sink.ended(name).length, name).toBeGreaterThan(0);
    }
    const calls = sink.messages.filter((message) => message.type === "call-ended");
    expect(calls.length).toBeLessThanOrEqual(callsPerMinute);
    expect(await owner.client.call("agents.setupRuns", {})).toEqual({ runs: [] });
    await stop(server);
  } finally {
    await sink.close();
  }
});

test("a UTF-8 character and an address split between PTY reads are delivered intact", async () => {
  script(
    "agent",
    String.raw`stty -echo
printf 'visit https://example.org/\xf0\x9f'
read -r answer
printf '\x90\x8b'`,
  );
  const server = await launch();
  const owner = await connect();
  const { run } = await owner.client.call("agents.setupStart", login);
  await owner.waitForEvent(
    (e) => e.name === "agents.setupOutput" && e.data.text.includes("example.org/"),
  );
  expect(output(owner).every((piece) => piece.link === undefined)).toBe(true);
  await owner.client.call("agents.setupInput", { run: run.id, text: "continue" });
  await finished(owner, run.id);
  expect(output(owner).at(-1)?.link).toBe("https://example.org/🐋");
  await stop(server);
});

test("a live install replaces the same unfinished line as a reconnect sees", async () => {
  script(
    "install",
    String.raw`stty -echo
printf 'begin\nold'
read -r line
printf '\rnew\n'
read -r line`,
  );
  const server = await launch();
  const owner = await connect();
  const { run } = await owner.client.call("agents.setupStart", install);
  const live = () =>
    output(owner).reduce(
      (text, piece) =>
        (piece.replace ? text.slice(0, text.lastIndexOf("\n") + 1) : text) + piece.text,
      "",
    );
  await owner.waitForEvent(() => live().endsWith("old"));
  await owner.client.call("agents.setupInput", { run: run.id, text: "continue" });
  await owner.waitForEvent(() => live().endsWith("new\n"));
  const later = await connect();
  expect((await later.client.call("agents.setupRuns", {})).runs[0].text).toBe("begin\nnew\n");
  expect(live()).toBe("begin\nnew\n");
  await owner.client.call("agents.setupInput", { run: run.id, text: "finish" });
  await finished(owner, run.id);
  await stop(server);
});

test("even an echoed key stays out of events, replies, files and logs", async () => {
  script(
    "agent",
    '[[ "$*" == "own login studio --api-key" ]] || exit 1\necho ready\nread -r line\necho "$line"',
  );
  const server = await launch();
  const peer = await connect();
  const start = await peer.client.call("agents.setupStart", {
    ...login,
    provider: "studio",
    apiKey: true,
  });
  await peer.waitForEvent((e) => e.name === "agents.setupOutput" && e.data.text.includes("ready"));
  const reply = await peer.client.call("agents.setupInput", { run: start.run.id, text: marker });
  const end = await finished(peer, start.run.id);
  expect(end.state).toBe("succeeded");
  const listed = await peer.client.call("agents.setupRuns", {});
  expect(JSON.stringify([start, reply, listed, peer.events]).includes(marker)).toBe(false);
  noMarker();
  await stop(server);
  noMarker();
  expect((server.stdout() + server.stderr()).includes(marker)).toBe(false);
});
