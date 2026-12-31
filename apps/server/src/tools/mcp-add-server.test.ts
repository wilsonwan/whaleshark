import { randomUUID, createHash } from "node:crypto";
import { existsSync, readFileSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  addProject,
  connect,
  dataDir,
  folder,
  root,
  start,
  startSession,
  timeline,
  turn,
  useSessionServers,
  waitForOpenRequests,
  waitForState,
} from "../test-session-server.ts";
import { sinkVariable } from "../fake-tool-scripts.ts";
import { FakeSink } from "./test-sink.ts";
import { describe, expect, onTestFinished, test } from "vite-plus/test";
import { setup, project } from "./test-session-tools.ts";
import { tick } from "./test-secrets.ts";

const tool = "mcp_add_server";
const input = {
  name: "notes",
  scope: "project",
  command: "notes",
  args: ["--public", "two words"],
  secretEnv: "NOTES_KEY",
};

async function scene(mode: "ask" | "accept-edits" | "full-access" = "full-access") {
  const dataDir = mkdtempSync(join(tmpdir(), "add-"));
  const h = setup({ mode, dataDir });
  onTestFinished(async () => {
    await h.stop();
    rmSync(dataDir, { recursive: true, force: true });
  });
  const { sessions, caller } = h;
  sessions.send({ session: caller, text: "Add the notes server" });
  await tick();
  const requests = () =>
    sessions.fetch({ session: caller }).items.filter((i) => i.kind === "request");
  const answer = (value: string | null, request = h.data(caller).request!.id) =>
    sessions.answer({ session: caller, request, answer: { kind: "secret", value } });
  const approve = (choice = "allow") =>
    sessions.answer({
      session: caller,
      request: h.data(caller).request!.id,
      answer: { kind: "approval", choice },
    });
  const list = h.optionsForTools.conversation!().mcpList!();
  return { ...h, dataDir, requests, answer, approve, list };
}

test.each(["ask", "accept-edits"] as const)(
  "discover, approve once and save a private folder key in %s",
  async (mode) => {
    const h = await scene(mode);
    expect(await h.call("find_tools", { query: tool })).toMatchObject({
      text: expect.stringContaining(tool),
    });
    const changes: string[][] = [];
    h.list.follow(() =>
      changes.push(h.list.enabled(project, "test").map((s) => h.list.get(s.id)!.status)),
    );
    const result = h.call(tool, input);
    await tick();
    expect(h.data(h.caller).state).toBe("needs-you");
    const approval = h.requests()[0]!;
    if (
      approval.kind !== "request" ||
      approval.details.kind !== "approval" ||
      approval.details.subject.kind !== "tool"
    )
      throw new Error("Missing approval");
    expect(JSON.parse(approval.details.subject.input!)).toEqual(input);
    const shown = JSON.stringify(approval);
    for (const field of ["notes", "--public", "NOTES_KEY", "current folder", "Allow once", "Deny"])
      expect(shown).toContain(field);
    expect(h.list.names()).toEqual([]);
    h.approve();
    await tick();
    expect(h.requests()).toMatchObject([
      { outcome: "answered" },
      {
        details: {
          kind: "secret",
          mcp: { name: "notes", scope: "project", variable: "NOTES_KEY" },
        },
        outcome: "open",
      },
    ]);
    const request = h.data(h.caller).request!.id;
    for (const bad of ["abc", "a\nbcd", "a".repeat(8193)]) expect(() => h.answer(bad)).toThrow();
    expect(await h.call("ask_for_secret", { label: "Another" })).toMatchObject({
      error: expect.stringContaining("already open"),
    });
    const key = randomUUID();
    h.answer(key);
    expect(() => h.answer("second", request)).toThrow();
    const reply = await result;
    const { id } = h.list.enabled(project, "test")[0]!;
    expect(reply).toMatchObject({ text: JSON.stringify({ id, name: "notes", scope: "project" }) });
    expect(changes).toEqual([["ok"]]);
    expect(h.list.enabled("other", "test")).toEqual([]);
    expect(h.list.get(id)).toMatchObject({
      enabled: false,
      transport: {
        kind: "command",
        env: {},
        args: input.args,
        secretEnv: [{ name: "NOTES_KEY", set: true }],
      },
    });
    expect(h.requests().at(-1)).toMatchObject({ outcome: "answered" });
    expect(h.data(h.caller).state).toBe("working");
    h.peer.request(1, "directory.subscribe", {});
    await tick();
    const database = h.db
      .prepare("SELECT name FROM sqlite_master WHERE type='table'")
      .all()
      .map(({ name }) => h.db.prepare('SELECT * FROM "' + String(name) + '"').all());
    expect(
      JSON.stringify([reply, h.logs, h.requests(), h.peer.sent, database], (_, v: unknown) =>
        typeof v === "bigint" ? String(v) : v,
      ),
    ).not.toContain(key);
    expect(h.list.allSecrets()).toEqual([key]);
  },
);

test("all folders without a key, exact scope and duplicate protection", async () => {
  const h = await scene();
  for (const invalid of [
    { scope: undefined },
    { value: "not allowed" },
    { project: "other" },
    { command: "./file" },
    { args: ["\n"] },
    { secretEnv: "bad-name" },
    { args: ["a".repeat(1000)] },
    { args: Array(5).fill("x".repeat(4096)), secretEnv: undefined },
  ])
    expect(await h.call(tool, { ...input, ...invalid })).toHaveProperty("error");
  const added = await h.result<{ id: string }>(tool, {
    name: "notes",
    scope: "all",
    command: "notes",
    args: [],
  });
  expect(h.list.enabled("other", "test")).toMatchObject([
    { id: added.id, transport: { secretEnv: [] } },
  ]);
  expect(h.db.prepare("SELECT * FROM mcp_switches").all()).toEqual([]);
  expect(await h.call(tool, input)).toMatchObject({ error: expect.stringContaining("already") });
  expect(h.requests()).toHaveLength(0);
});

test("a full list refuses the addition before asking for the key", async () => {
  const h = await scene("ask");
  for (let i = 0; i < 50; i++)
    h.list.add({
      name: "existing-" + i,
      enabled: false,
      transport: { kind: "command", command: "notes", args: [], env: {}, secretEnv: [] },
    });
  expect(await h.call(tool, input)).toMatchObject({ error: expect.stringContaining("50") });
  expect(h.list.names()).toHaveLength(50);
  expect(h.requests()).toEqual([]);
});

test("an all-folders approval without a key saves exactly once", async () => {
  const h = await scene("ask");
  const pending = h.call(tool, { name: "docs", scope: "all", command: "reader", args: [] });
  await tick();
  expect(h.requests()).toMatchObject([
    {
      details: {
        kind: "approval",
        reason: expect.stringContaining("all folders on this computer"),
      },
    },
  ]);
  expect(h.list.names()).toEqual([]);
  h.approve();
  expect(await pending).toHaveProperty("text");
  expect(h.requests()).toHaveLength(1);
  expect(h.list.enabled("other", "test")).toMatchObject([{ name: "docs" }]);
});

test("declining permission asks for no key", async () => {
  const h = await scene("ask");
  const pending = h.call(tool, input);
  await tick();
  h.approve("deny");
  expect(await pending).toHaveProperty("error");
  expect(h.requests()).toHaveLength(1);
  expect(h.list.names()).toEqual([]);
});

test.each(["decline", "withdraw", "stop", "ended", "mode", "conflict", "storage", "switch"])(
  "Full access still waits and leaves no partial addition after %s",
  async (action) => {
    const h = await scene();
    const controller = new AbortController();
    const pending = h.call(tool, input, h.caller, controller.signal);
    await tick();
    const request = h.data(h.caller).request!.id;
    expect(h.requests()).toMatchObject([{ details: { kind: "secret" } }]);
    if (action === "withdraw") controller.abort();
    else if (action === "ended") h.agent.report({ type: "turn-ended", outcome: "done" });
    else if (action === "stop") {
      const stopped = h.sessions.stop({ session: h.caller });
      await tick();
      h.agent.report({ type: "turn-ended", outcome: "interrupted" });
      await stopped;
    } else {
      if (action === "mode") await h.sessions.setMode({ session: h.caller, mode: "ask" });
      if (action === "conflict")
        h.list.add({
          name: "notes",
          enabled: false,
          transport: { kind: "command", command: "other", args: [], env: {}, secretEnv: [] },
        });
      if (action === "storage") writeFileSync(join(h.dataDir, "mcp"), "blocked");
      if (action === "switch")
        h.db.exec(
          "CREATE TRIGGER no_switch BEFORE INSERT ON mcp_switches BEGIN SELECT RAISE(ABORT,'blocked'); END",
        );
      h.answer(action === "decline" ? null : randomUUID());
    }
    expect(await pending).toHaveProperty("error");
    expect(() => h.answer("late", request)).toThrow();
    expect(h.list.names()).toEqual(action === "conflict" ? ["notes"] : []);
    expect(h.failed).toEqual([]);
    expect(h.list.allSecrets()).toEqual([]);
    expect(h.db.prepare("SELECT * FROM mcp_switches").all()).toHaveLength(0);
    if (action === "switch") expect(readdirSync(join(h.dataDir, "mcp", "secrets"))).toEqual([]);
    if (["storage", "conflict", "switch"].includes(action))
      expect(h.requests().at(-1)).toMatchObject({
        outcome: "cancelled",
        details: { mcpSaveFailed: true },
      });
  },
);

describe("managed agent", () => {
  useSessionServers();
  test("only a new eligible session runs the program with its key", async () => {
    const sink = await FakeSink.open(join(root, "sink.sock"));
    try {
      const server = await start("sessions", {
        WHALESHARK_TERMINAL_HOST: "detached",
        [sinkVariable]: sink.path,
      });
      const client = await connect();
      const current = await addProject(client);
      const owner = await startSession(client, "fake", current, "full-access");
      const digest = join(folder, "received");
      const program = new URL("../mcp/stdio-notes.ts", import.meta.url).href;
      writeFileSync(
        join(folder, "notes.mjs"),
        `import {writeFileSync} from "node:fs";
 import {createHash} from "node:crypto";
 writeFileSync("received",createHash("sha256").update(process.env.KEY ?? "").digest("hex"));
 await import(${JSON.stringify(program)});`,
      );
      const value = randomUUID();
      expect(await turn(client, owner, "tools-add-notes")).toBe("needs-you");
      const request = (await waitForOpenRequests(client, owner))[0]!;
      expect(request.details).toMatchObject({
        kind: "secret",
        mcp: { variable: "KEY", scope: "project" },
      });
      await client.client.call("sessions.answer", {
        session: owner,
        request: request.request,
        answer: { kind: "secret", value },
      });
      await waitForState(client, owner, "done");
      expect(existsSync(digest)).toBe(false);
      const fresh = await startSession(client, "fake", current);
      expect(await turn(client, fresh, "tools-relay")).toBe("done");
      expect(await timeline(client, fresh)).toContainEqual(
        expect.objectContaining({ kind: "agent", text: "local-notes Notes.lookup-1" }),
      );
      expect(readFileSync(digest, "utf8")).toBe(createHash("sha256").update(value).digest("hex"));
      expect(
        JSON.stringify([
          sink.messages,
          client.events,
          await timeline(client, owner),
          server.stdout(),
          server.stderr(),
        ]),
      ).not.toContain(value);
      for (const name of ["server.db", "server.db-wal"]) {
        const file = join(dataDir, name);
        if (existsSync(file)) expect(readFileSync(file).includes(value)).toBe(false);
      }
    } finally {
      await sink.close();
    }
  });
});
