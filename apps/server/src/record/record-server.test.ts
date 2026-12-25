import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { hostname, userInfo } from "node:os";
import { join } from "node:path";
import { text as streamText } from "node:stream/consumers";
import { formatTrace } from "@whaleshark/protocol";
import { expect, test, vi } from "vite-plus/test";
import { commitAll, initRepository, testGitEnvironment, write } from "../git-test-support.ts";
import {
  connect,
  dataDir,
  folder,
  home,
  refusal,
  root,
  start,
  startSession,
  stop,
  turn,
  useSessionServers,
  waitForOpenRequests,
  waitForState,
} from "../test-session-server.ts";
import { withTimeout, type ProtocolClient } from "../test-support.ts";
import { startProvider } from "../dictation/test-cloud.ts";
import { recordFolderName } from "./files.ts";
import { readEvents, readSpans, recordText } from "./test-reading.ts";

vi.setConfig({ testTimeout: 60_000 });
useSessionServers();

const mark = "zebrafish";
const secret = `sk-${mark}-4f9a1c7e`;

const recordFolder = () => join(dataDir, recordFolderName);

const spansOf = (name: string) =>
  readSpans(recordFolder()).filter((span) => span.name.split(" ")[0] === name);

async function projectAt(client: ProtocolClient, path: string) {
  mkdirSync(path, { recursive: true });
  const { project } = await client.client.call("projects.add", { path });
  await client.client.call("projects.setTrust", { project: project.id, trust: "trusted" });
  return project.id;
}

test("a session full of secrets, names and paths leaves none of them in the record", async () => {
  const env = testGitEnvironment(root);
  const path = join(root, `project-${mark}`);
  mkdirSync(path);
  initRepository(env, path);
  write(path, `file-${mark}.txt`, `content ${secret}`);
  commitAll(env, path);
  const server = await start("sessions", { SOME_VARIABLE: secret });
  const client = await connect();
  const callAnything = client.client.call.bind(client.client) as (
    method: string,
    params: object,
  ) => Promise<unknown>;
  const project = await projectAt(client, path);
  await client.client.call("projects.rename", { id: project, name: `Project ${mark}` });
  await client.client.call("projects.setVariables", {
    project,
    env: [{ name: "API_NAME", value: secret }],
  });
  await client.client.call("settings.update", {
    displayName: `Computer ${mark}`,
    agentPreferences: { fake: { added: [{ id: `model-${mark}`, name: `Model ${mark}` }] } },
  });
  await client.client.call("mcp.add", {
    name: `mcp-${mark}`,
    enabled: true,
    transport: {
      kind: "command",
      command: `/nowhere/${mark}`,
      args: [secret],
      env: { NAME: secret },
      secretEnv: [],
    },
  });
  const session = await startSession(client, "fake", project, "ask");
  await client.client.call("sessions.rename", { session, title: `Title ${mark}` });
  await client.client.call("sessions.setModel", {
    session,
    model: `model-${mark}`,
    thinkingLevel: null,
  });
  for (const script of ["default", "tools", "fail"])
    await turn(client, session, `${script} ${secret} in ${path}`);
  await client.client.call("sessions.send", { session, text: `approval ${secret}` });
  const [request] = await waitForOpenRequests(client, session);
  await client.client.call("sessions.answer", {
    session,
    request: request!.request,
    answer: { kind: "approval", choice: "once" },
  });
  await waitForState(client, session, "done", client.events.length - 1);
  await refusal(client.client.call("files.read", { target: { session }, path: `${mark}.txt` }));
  await refusal(client.client.call("projects.add", { path: `/nowhere/${mark}` }));
  await refusal(callAnything(`method.${mark}`, { [mark]: secret }));
  await stop(server);

  const text = recordText(recordFolder());
  expect(spansOf("invoke_agent")).toHaveLength(4);
  expect(spansOf("invoke_agent")[0]!.attributes["gen_ai.request.model"]).toBe("other-1");
  expect(spansOf("execute_tool").length).toBeGreaterThan(8);
  const found = [
    mark,
    secret,
    path,
    root,
    home,
    dataDir,
    folder,
    hostname(),
    `"${userInfo().username}"`,
    "/nowhere",
    "folders.ts",
    "lookup_issue",
    "pnpm",
    "Fake agent",
    "on purpose",
    "The preview",
  ].filter((piece) => text.includes(piece));
  expect(found).toEqual([]);
});

test("one trace joins what an app did, its call and the turn, and nothing of the app gets in", async () => {
  const server = await start();
  const client = await connect();
  const project = await projectAt(client, folder);
  const session = await startSession(client, "fake", project);
  const theirs = { trace: "4bf92f3577b34da6a3ce929d0e0e4736", span: "00f067aa0ba902b7" };
  const { client: app } = client;
  await app.call(
    "sessions.send",
    { session, text: `tools ${secret}` },
    { trace: formatTrace(theirs) },
  );
  await waitForState(client, session, "done", client.events.length - 1);
  await app.call("ping", {}, { trace: `zebrafish-${secret}` });
  const now = Date.now();
  const entry = { ...theirs, operation: "app_send", session, start: now - 400, seconds: 0.3 };
  await app.call("record.add", {
    now,
    entries: [entry, { ...entry, span: "b7ad6b7169203331", error: mark, step: secret }],
  });
  const { text, hours } = await app.call("record.export", { hours: 24 });
  expect(hours).toBe(24);
  expect(text).toContain('"what":"app_send"');
  expect(text).not.toContain(theirs.trace);
  expect(text).not.toContain(session);
  const { compared, turns, columns } = await app.call("record.report", {
    range: "day",
    zone: "Europe/Atlantis",
  });
  expect(compared).toBe(false);
  expect(columns).toHaveLength(24);
  expect(turns).toMatchObject([{ session, running: false }]);
  await stop(server);

  const [call] = spansOf("call").filter(({ name }) => name === "call sessions.send");
  expect(call).toMatchObject({ trace: theirs.trace, parent: theirs.span });
  expect(spansOf("invoke_agent")).toEqual([
    expect.objectContaining({ trace: theirs.trace, parent: call!.span }),
  ]);
  expect(spansOf("app_send").map(({ span, resource }) => [span, resource["service.name"]])).toEqual(
    [
      [theirs.span, "whaleshark-server"],
      ["b7ad6b7169203331", "whaleshark-server"],
    ],
  );
  const written = recordText(recordFolder()) + text;
  expect([mark, secret].filter((piece) => written.includes(piece))).toEqual([]);
});

test("the server's program answers from the record while the server runs and after it", async () => {
  const server = await start();
  const client = await connect();
  const project = await projectAt(client, folder);
  const session = await startSession(client, "fake", project, "ask");
  await turn(client, session, "tools");
  const ask = async (...args: string[]) => {
    const child = spawn(
      process.execPath,
      [join(import.meta.dirname, "../main.ts"), "record", ...args, "--data-dir", dataDir],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    const [out, err, [code]] = await Promise.all([
      streamText(child.stdout),
      streamText(child.stderr),
      once(child, "close"),
    ]);
    return { out, err, code: code as number };
  };
  await vi.waitFor(
    async () => {
      const shown = await ask("show", session);
      expect(shown).toMatchObject({ code: 0, err: "" });
      expect(shown.out).toContain("of the test agent");
      expect(shown.out).toContain("done");
    },
    { timeout: 20_000, interval: 200 },
  );
  await stop(server);

  const summary = await ask("summary", "--json");
  expect(summary.code).toBe(0);
  expect(JSON.parse(summary.out)).toMatchObject({ format: 1, question: "summary" });
  expect(summary.out).not.toContain("\u001b");
  const shared = await ask("export");
  expect(shared.code).toBe(0);
  expect(shared.out).toContain('"gen_ai.conversation.id":"session-1"');
  const ids = readSpans(recordFolder()).flatMap(({ trace, span, attributes, resource }) => [
    trace,
    span,
    ...Object.entries({ ...attributes, ...resource }).flatMap(([name, value]) =>
      name.endsWith(".id") ? [String(value)] : [],
    ),
  ]);
  expect(ids).toContain(session);
  expect(ids).toContain(project);
  expect(ids.filter((id) => shared.out.includes(id))).toEqual([]);
  expect((await ask("nothing")).code).toBe(2);
});

test("a turn says where its time went, in files for this user only", async () => {
  const server = await start();
  const client = await connect();
  const project = await projectAt(client, folder);
  const session = await startSession(client, "fake", project, "ask");
  await turn(client, session, "tools");
  await client.client.call("sessions.send", { session, text: "approval" });
  const [request] = await waitForOpenRequests(client, session);
  await client.client.call("sessions.answer", {
    session,
    request: request!.request,
    answer: { kind: "approval", choice: "once" },
  });
  await waitForState(client, session, "done", client.events.length - 1);
  await stop(server);

  const turns = spansOf("invoke_agent");
  expect(turns.map((span) => span.name)).toEqual(["invoke_agent fake", "invoke_agent fake"]);
  expect(turns[0]!.attributes).toMatchObject({
    "gen_ai.conversation.id": session,
    "whaleshark.project.id": project,
    "whaleshark.outcome": "done",
    "whaleshark.turn.cause": "message",
    "whaleshark.turn.new_process": true,
    "whaleshark.turn.tools": 3,
    "whaleshark.turn.tools_failed": 2,
    "whaleshark.turn.first_output": expect.any(Number),
  });
  const tools = spansOf("execute_tool").filter((span) => span.parent === turns[0]!.span);
  expect(tools.map((span) => [span.name, span.attributes["error.type"]])).toEqual([
    ["execute_tool shell", "tool_failed"],
    ["execute_tool search", undefined],
    ["execute_tool other", "tool_failed"],
  ]);
  expect(tools[0]!.attributes).toMatchObject({
    "whaleshark.command.kind": "lint",
    "process.exit.code": 2,
  });
  const [wait] = spansOf("wait_for_person");
  expect(wait).toMatchObject({
    parent: turns[1]!.span,
    attributes: { "whaleshark.wait.kind": "approval", "whaleshark.outcome": "answered" },
  });
  expect(turns[1]!.attributes["whaleshark.waited"]).toBeCloseTo(wait!.seconds, 1);
  const processes = spansOf("agent_process").map(({ attributes }) => attributes);
  expect(processes).toContainEqual(
    expect.objectContaining({ "gen_ai.agent.name": "fake", "gen_ai.conversation.id": session }),
  );
  expect(spansOf("server_run")[0]!.attributes).toMatchObject({ "whaleshark.outcome": "stopped" });

  expect(statSync(recordFolder()).mode & 0o777).toBe(0o700);
  for (const name of readdirSync(recordFolder()))
    expect(statSync(join(recordFolder(), name)).mode & 0o777).toBe(0o600);
});

test.each([
  { agent: "claudecode", setup: "sessions", scripts: ["default", "usage-10"] },
  { agent: "codex", setup: "codex", scripts: ["default"] },
])("a turn of $agent says the same as one of any agent", async ({ agent, setup, scripts }) => {
  const server = await start(setup);
  const client = await connect();
  const session = await startSession(client, agent, await projectAt(client, folder));
  for (const script of scripts) expect(await turn(client, session, script)).toBe("done");
  await stop(server);
  const turns = spansOf("invoke_agent");
  expect(turns.map(({ name }) => name)).toEqual(scripts.map(() => `invoke_agent ${agent}`));
  expect(turns[0]!.attributes).toMatchObject({
    "gen_ai.agent.name": agent,
    "whaleshark.turn.first_output": expect.any(Number),
    "whaleshark.outcome": "done",
  });
  expect(turns.at(-1)!.attributes).toMatchObject({
    "gen_ai.usage.input_tokens": expect.any(Number),
    "gen_ai.usage.output_tokens": expect.any(Number),
  });
  const tools = spansOf("execute_tool").filter(({ parent }) => parent === turns[0]!.span);
  expect(tools).toHaveLength(turns[0]!.attributes["whaleshark.turn.tools"] as number);
  expect(tools.map(({ name }) => name)).toContain("execute_tool shell");
  expect(spansOf("agent_process").map(({ name }) => name)).toContain(`agent_process ${agent}`);
});

test("a server that was killed leaves a turn that the next start closes as cut off", async () => {
  const server = await start();
  const client = await connect();
  const project = await projectAt(client, folder);
  const session = await startSession(client, "fake", project);
  await client.client.call("sessions.send", { session, text: "slow" });
  const [begun] = await vi.waitFor(() => {
    const events = readEvents(recordFolder()).filter(({ name }) => name === "invoke_agent.started");
    expect(events).toHaveLength(1);
    const { spans } = JSON.parse(readFileSync(join(recordFolder(), "open.json"), "utf8")) as {
      spans: { operation: string }[];
    };
    expect(spans.map(({ operation }) => operation)).toContain("invoke_agent");
    return events;
  });
  expect(spansOf("invoke_agent")).toEqual([]);
  server.child.kill("SIGKILL");
  await withTimeout(server.exited, 10_000, "the server to die");
  const last = Math.max(
    ...["traces.jsonl", "events.jsonl", "open.json"].flatMap((name) => {
      const stats = statSync(join(recordFolder(), name), { throwIfNoEntry: false });
      return stats ? [stats.mtimeMs] : [];
    }),
  );

  await stop(await start());
  const cut = spansOf("invoke_agent");
  expect(cut).toEqual([
    expect.objectContaining({
      trace: begun!.trace,
      span: begun!.span,
      attributes: expect.objectContaining({
        "gen_ai.conversation.id": session,
        "whaleshark.outcome": "cut_off",
        "error.type": "cut_off",
      }) as unknown,
    }),
  ]);
  expect(cut[0]!.end).toBeLessThanOrEqual(Math.ceil(last));
  const runs = spansOf("server_run").map((span) => span.attributes["whaleshark.outcome"]);
  expect(runs).toEqual(["cut_off", "stopped"]);
  const instances = new Set(
    spansOf("server_run").map(({ resource }) => resource["service.instance.id"]),
  );
  expect(instances.size).toBe(2);
});

test("switching the record back on forgets the last report", async () => {
  const server = await start();
  const client = await connect();
  const session = await startSession(client, "fake", await projectAt(client, folder));
  await turn(client, session, "fail");
  const report = () => client.client.call("record.report", { range: "week", zone: "UTC" });
  expect((await report()).turns).toMatchObject([{ session }]);
  await client.client.call("settings.update", { keepRecord: false });
  await vi.waitFor(() => expect(() => statSync(recordFolder())).toThrow());
  await client.client.call("settings.update", { keepRecord: true });
  expect((await report()).turns).toEqual([]);
  await stop(server);
});

test("switching the record off removes it, and it stays off", async () => {
  const server = await start();
  const client = await connect();
  await vi.waitFor(() => expect(readdirSync(recordFolder())).toContain("events.jsonl"));
  await client.client.call("settings.update", { keepRecord: false });
  await vi.waitFor(() => expect(() => statSync(recordFolder())).toThrow());
  await expect(
    client.client.call("record.report", { range: "week", zone: "UTC" }),
  ).rejects.toMatchObject({ failure: { code: "not_found" } });
  await stop(server);
  await stop(await start());
  expect(() => statSync(recordFolder())).toThrow();
});

test("the record goes to the receiver a person names, and again after a start", async () => {
  const got: { path: string; body: string }[] = [];
  const service = await startProvider(async (request, response) => {
    got.push({ path: request.url!, body: await streamText(request) });
    response.end();
  });
  try {
    let server = await start();
    let client = await connect();
    await refusal(client.client.call("projects.add", { path: `/nowhere/${mark}` }));
    await client.client.call("record.testReceiver", { address: service.origin });
    expect(got).toHaveLength(2);
    await client.client.call("record.setReceiver", { address: service.origin, key: secret });
    expect(await client.client.call("record.receiver", {})).toEqual({
      address: service.origin,
      keySet: true,
    });
    await stop(server);
    got.length = 0;

    server = await start();
    client = await connect();
    await refusal(client.client.call("projects.add", { path: `/nowhere/${mark}` }));
    await vi.waitFor(
      () => expect(got.map(({ body }) => body).join("\n")).toContain("call projects.add"),
      { timeout: 20_000 },
    );
    const text = got.map(({ body }) => body).join("\n");
    expect(text).toContain("server_start");
    for (const piece of [mark, dataDir, service.origin]) expect(text).not.toContain(piece);
    await stop(server);
  } finally {
    await service.close();
  }
});
