import { offersAgent } from "../test-acp-offers.ts";
import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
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
  stop,
  useSessionServers,
  waitUntilGone,
} from "../test-session-server.ts";
import { connectProtocolClient, storedFiles, type ProtocolClient } from "../test-support.ts";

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

function launch() {
  return start("agent-setup", {
    PATH: join(home, "bin"),
    TMPDIR: root,
    WHALESHARK_TERMINAL_HOST: "detached",
    WHALESHARK_TEST: marker,
    CLAUDE_CODE_SESSION_ID: marker,
    TEST_PASSWORD: marker,
    TOOLS_TOKEN: marker,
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
  const kept = storedFiles(dataDir).filter(({ bytes }) => bytes.includes(marker));
  expect(kept.map(({ path }) => path)).toEqual([]);
}

test("sign-in stays with its starter, submits one line, hides an echoed key and leaves no transcript", async () => {
  writeFileSync(
    join(home, "agent"),
    `#!${process.execPath}
const {env,stdin,stdout,argv}=process;
if(process.cwd()!==env.HOME||env.TERM!=="xterm-256color"||stdout.columns!==100||stdout.rows!==30)process.exit(2);
if(env.WHALESHARK_TEST||env.CLAUDE_CODE_SESSION_ID||env.TEST_PASSWORD||env.TOOLS_TOKEN)process.exit(3);
if(argv.slice(2).join(" ")==="own login studio --api-key"){
  console.log("ready");
  stdin.once("data",line=>{stdout.write(line);process.exit(0)});
}else{
  if(argv.length!==6||argv[2]!=="own"||argv[3]!=="login"||argv[5]!=="last")process.exit(4);
  stdin.setRawMode(true);
  console.log("visit https://example.org/"+argv[4]);
  let line="";
  stdin.on("data",part=>{
    line+=part;
    if(line.length>=argv[4].length+8)process.exit(line===argv[4]+"-answer\\r"?0:5);
  });
}`,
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
    const keyed = await other.client.call("agents.setupStart", {
      ...login,
      provider: "studio",
      apiKey: true,
    });
    await other.waitForEvent(
      (e) => e.name === "agents.setupOutput" && e.data.text.includes("ready"),
    );
    const reply = await other.client.call("agents.setupInput", {
      run: keyed.run.id,
      text: marker,
    });
    expect((await finished(other, keyed.run.id)).state).toBe("succeeded");
    const listed = await other.client.call("agents.setupRuns", {});
    expect(JSON.stringify([keyed, reply, listed, other.events]).includes(marker)).toBe(false);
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

test("everyone sees the output of an install, a later client gets its tail and the fresh state, shutdown ends a sign-in that ignores signals", async () => {
  script(
    "install",
    `printf 'https://example.org/install\\n'
while [[ ! -e "$HOME/finish" ]]; do /bin/sleep 0.01; done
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
  expect(await owner.client.call("agents.setupInput", { run: run.id, text: "answer" })).toEqual({});
  writeFileSync(join(home, "finish"), "");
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
    ).toBe("https://example.org/install\n");
    expect(output(client).every((e) => e.link === undefined)).toBe(true);
  }
  expect((await third.client.call("agents.setupRuns", {})).runs[0]).not.toHaveProperty("text");
  expect((await third.client.call("agents.list", {})).agents[0].state).toBe("ready");
  script("agent", 'trap "" TERM HUP; echo "$$"; exec /bin/sleep 90');
  chmodSync(join(home, "agent"), 0o700);
  const starter = await connect();
  await starter.client.call("agents.setupStart", login);
  await starter.waitForEvent((e) => e.name === "agents.setupOutput");
  const pid = Number(output(starter)[0].text);
  expect(pid).toBeGreaterThan(1);
  await stop(server);
  await waitUntilGone(pid);
});

test("sign-in stops on a crash", async () => {
  script("agent", 'trap "exit 0" HUP\necho "$$"\nread -r answer');
  const server = await launch();
  const owner = await connect();
  await owner.client.call("agents.setupStart", login);
  await owner.waitForEvent((e) => e.name === "agents.setupOutput");
  const pid = Number(output(owner)[0].text);
  expect(pid).toBeGreaterThan(1);
  server.child.kill("SIGKILL");
  await server.exited;
  await waitUntilGone(pid);
});

test("added agent terminal sign-in stays private and can be stopped or completed", async () => {
  await launch();
  const owner = await connect();
  const other = await connect();
  const agent = (await owner.client.call("agents.acp", offersAgent(home))).id!;
  const login = { agent, action: "signIn" as const, acpMethod: "login" };
  await expect(
    owner.client.call("agents.setupStart", { ...login, acpMethod: "missing" }),
  ).rejects.toThrow();
  for (const cancel of [true, false]) {
    const { run } = await owner.client.call("agents.setupStart", login);
    await owner.waitForEvent(
      (e) =>
        e.name === "agents.setupOutput" &&
        e.data.run === run.id &&
        e.data.text.includes("Account code"),
    );
    expect(output(other)).toEqual([]);
    expect(
      (await other.client.call("agents.setupRuns", {})).runs.find((item) => item.id === run.id),
    ).not.toHaveProperty("text");
    await expect(
      other.client.call("agents.setupInput", { run: run.id, text: "1234" }),
    ).rejects.toThrow(/starting connection/);
    await expect(other.client.call("agents.setupStop", { run: run.id })).rejects.toThrow(
      /starting connection/,
    );
    if (cancel) await owner.client.call("agents.setupStop", { run: run.id });
    else await owner.client.call("agents.setupInput", { run: run.id, text: "1234" });
    expect((await finished(owner, run.id)).state).toBe(cancel ? "stopped" : "succeeded");
  }
});

test("agent sign-in offers its link only to the owner and verifies it in a new process", async () => {
  await launch();
  const owner = await connect();
  const other = await connect();
  const agent = (await owner.client.call("agents.acp", offersAgent(home))).id!;
  const { run } = await owner.client.call("agents.setupStart", {
    agent,
    action: "signIn",
    acpMethod: "device",
  });
  expect((await finished(owner, run.id)).state).toBe("succeeded");
  expect(output(owner).some((row) => row.link === "https://example.org/verify")).toBe(true);
  expect(output(other)).toEqual([]);
});
