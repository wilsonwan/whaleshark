import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { errorCode } from "@whaleshark/protocol";
import { expect, test, vi } from "vite-plus/test";
import {
  addProject,
  agentPids,
  connect,
  entityData,
  home,
  known,
  refusal,
  root,
  start,
  startSession,
  stop,
  timeline,
  turn,
  useSessionServers,
  waitForOpenRequests,
  waitForState,
} from "./test-session-server.ts";

vi.setConfig({ testTimeout: 30000 });
useSessionServers();

async function open(mode?: string) {
  const server = await start("codex");
  const client = await connect();
  const project = await addProject(client);
  const session = await startSession(client, "codex", project, "ask");
  await client.client.call("timeline.subscribe", { session });
  if (mode) {
    mkdirSync(join(home, ".codex-stand-in"), { recursive: true });
    writeFileSync(join(home, ".codex-stand-in", "start"), mode);
  }
  const items = async (id = session) => known(await timeline(client, id));
  const play = (text: string, id = session) => turn(client, id, text);
  const inspect = async (...values: string[]) => {
    const privateValues = [...values, "private configuration value", "private startup diagnostic"];
    const check = (content: string | Buffer) =>
      expect(privateValues.some((v) => content.includes(v))).toBe(false);
    check(JSON.stringify([client.events, await items()]));
    await stop(server);
    check(server.stdout() + server.stderr());
    for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
      const path = join(entry.parentPath, entry.name);
      check(path);
      if (entry.isFile()) {
        const bytes = readFileSync(path);
        check(bytes);
        expect(
          /part one [a-zA-Z0-9_-]{17}|[a-zA-Z0-9_-]{26} part two/u.test(bytes.toString("latin1")),
        ).toBe(false);
      }
    }
  };
  const info = async (id = session) => {
    expect(await play("mcp-info", id)).toBe("done");
    const last = (await items(id)).at(-1);
    if (last?.kind !== "agent") throw new Error("Missing settings");
    return JSON.parse(last.text) as { url: string; digest: string; name: string }[];
  };
  return { client, server, session, project, items, play, info, inspect };
}

test("Codex calls the endpoint, keeps the first title and replaces only the reopened grant", async () => {
  const { client, server, project, session, items, play, info, inspect } = await open();
  expect(await play("mcp-message")).toBe("done");
  expect((await items()).filter((i) => i.kind === "notice")).toMatchObject([
    { text: "tools check" },
  ]);
  expect((await items()).filter((i) => i.kind === "tool")).toMatchObject([
    { status: "done", tool: { kind: "other", name: "whaleshark.show_message", output: "Shown." } },
  ]);
  expect((await entityData(client, "session", session)).title).toBe("mcp-message");
  const [first] = await info();
  expect(first).toMatchObject({
    name: "whaleshark",
    url: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/u),
    digest: expect.stringMatching(/^[a-f0-9]{64}$/u),
  });
  const neighbour = await startSession(client, "codex", project);
  const [second] = await info(neighbour);
  const pid = agentPids(server, session)[0];
  expect(await play("exit")).toBe("done");
  await server.waitForLog(new RegExp(`process ${pid} of session ${session} ended`));
  const [again] = await info();
  expect(new Set([first.digest, second.digest, again.digest]).size).toBe(3);
  expect(await play("mcp-message")).toBe("done");
  expect(await play("mcp-message", neighbour)).toBe("done");
  expect(readdirSync(join(home, ".codex-stand-in", "threads"))).toHaveLength(2);
  await inspect();
});

test.each(["answer", "refuse", "stop"])(
  "the person may %s a secret request after discovery",
  async (action) => {
    const { client, session, items, inspect, play } = await open();
    await client.client.call("sessions.send", { session, text: "mcp-find-secret" });
    const [request] = await waitForOpenRequests(client, session);
    expect(request.details).toMatchObject({ kind: "secret", label: "check" });
    const value = randomBytes(21).toString("hex");
    const answer = () =>
      client.client.call("sessions.answer", {
        session,
        request: request.request,
        answer: { kind: "secret", value: action === "refuse" ? null : value },
      });
    if (action === "stop") {
      await client.client.call("sessions.stop", { session });
      await waitForState(client, session, "stopped");
      expect(await play("history")).toBe("done");
      expect(await refusal(answer())).toMatchObject({ code: errorCode.requestClosed });
    } else {
      await answer();
      await waitForState(client, session, "done");
    }
    const lines = await items();
    expect(lines.filter((i) => i.kind === "request")).toMatchObject([
      { outcome: action === "stop" ? "cancelled" : action === "refuse" ? "dismissed" : "answered" },
    ]);
    if (action === "answer") {
      expect(lines.at(-1)).toMatchObject({
        text: createHash("sha256").update(value).digest("hex"),
      });
      expect(lines.filter((i) => i.kind === "tool")).toMatchObject([
        { tool: { name: "whaleshark.find_tools" } },
        { tool: { name: "whaleshark.ask_for_secret", output: "[secret]" } },
      ]);
    } else if (action === "refuse") expect(lines.at(-1)).toMatchObject({ text: "Refused" });
    await inspect(value);
  },
);

test("completed messages stay filtered in notifications, storage and the next session_read", async () => {
  const { session, play, items, inspect, client } = await open();
  expect(await play("mcp-pieces")).toBe("done");
  expect(await play("mcp-read " + session)).toBe("done");
  const messages = (await items()).filter((i) => i.kind === "agent");
  expect(messages.at(-1)?.text === "Withheld").toBe(true);
  expect(messages.map((i) => i.text.includes("[secret]"))).toEqual([true, true, true, false]);
  expect(
    /part one [a-zA-Z0-9_-]{17}|[a-zA-Z0-9_-]{26} part two/u.test(JSON.stringify(client.events)),
  ).toBe(false);
  await inspect();
});

test("a one-minute hold ends when Codex clears it", async () => {
  const { client, session, items, play } = await open();
  await client.client.call("sessions.send", { session, text: "mcp-hold" });
  await expect
    .poll(async () => (await items()).at(-1), { timeout: 10000 })
    .toMatchObject({ kind: "agent", streaming: false });
  expect(await entityData(client, "session", session)).toMatchObject({
    state: "working",
    hold: { reason: "check" },
  });
  expect((await items()).filter((i) => i.kind === "tool")).toMatchObject([
    { tool: { name: "whaleshark.keep_working", input: expect.stringContaining('"minutes":1') } },
  ]);
  expect(await play("mcp-clear")).toBe("done");
  expect((await entityData(client, "session", session)).hold).toBeFalsy();
});

test.each(["mcp-clash", "mcp-refused", "mcp-failed", "mcp-late"])(
  "%s warns once without changing the declaration",
  async (mode) => {
    const { client, server, play, info, items, inspect } = await open(mode);
    expect(await play(mode === "mcp-late" ? mode : "history")).toBe("done");
    expect((await info()).length).toBe(mode === "mcp-clash" || mode === "mcp-refused" ? 0 : 1);
    const notices = (await items()).filter((i) => i.kind === "notice");
    expect(notices).toHaveLength(1);
    expect(server.stderr().split(notices[0].text)).toHaveLength(2);
    expect((await client.client.call("agents.list", {})).agents).toMatchObject([
      { id: "codex", tools: true },
    ]);
    await inspect();
  },
);

test("on start and resume Codex reaches switched-on command servers and preserves its own notes server", async () => {
  const { client, server, session, play, items, info, inspect } = await open();
  for (const name of ["notes", "calendar", "search"])
    await client.client.call("mcp.add", {
      name,
      enabled: true,
      transport: {
        kind: "command",
        command: process.execPath,
        args: [new URL("./codex-relay-stand-in.ts", import.meta.url).pathname],
        env: {},
        secretEnv: [],
      },
    });
  for (const count of [1, 2]) {
    const seen = await info();
    expect(seen.map((s) => s.name).sort()).toEqual(["calendar", "search", "whaleshark"]);
    expect(new Set(seen.map((s) => s.digest)).size).toBe(1);
    expect(new Set(seen.map((s) => s.url)).size).toBe(3);
    expect(
      (await items()).filter((i) => i.kind === "notice" && i.text.includes("notes")),
    ).toHaveLength(count);
    expect(await play("mcp-relay")).toBe("done");
    const last = (await items()).at(-1);
    for (const name of ["calendar", "search"])
      expect(last?.kind === "agent" && last.text).toContain(name + " show_message");
    if (count === 1) {
      const pid = agentPids(server, session)[0];
      expect(await play("exit")).toBe("done");
      await server.waitForLog(new RegExp(`process ${pid} of session ${session} ended`));
    }
  }
  await inspect();
});

test("a child cannot echo the grant across its prompt and report", async () => {
  const { items, play, inspect } = await open();
  expect(await play("subagent-echo")).toBe("done");
  expect((await items()).filter((i) => i.kind === "subagent")).toMatchObject([
    { description: "part one [secret]", result: "[secret] part two [secret]" },
  ]);
  await inspect("echo-child");
});
