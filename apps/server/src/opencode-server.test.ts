import {
  mkdirSync,
  readdirSync,
  renameSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Answer, PermissionMode } from "@whaleshark/protocol";
import { describe, expect, onTestFinished, test, vi } from "vite-plus/test";
import { commitAll, initRepository, testGitEnvironment, write } from "./git-test-support.ts";
import { conversationGoneText } from "./sessions.ts";
import {
  addProject,
  agentPids,
  checkOrder,
  connect,
  dataDir,
  entityData,
  folder,
  home,
  isRunning,
  known,
  refusal,
  root,
  start,
  startSession,
  states,
  stop,
  timeline,
  turn,
  useSessionServers,
  waitForAgentItem,
  waitForOpenRequests,
  waitForState,
  waitUntilGone,
} from "./test-session-server.ts";
import { type ProtocolClient, type ServerProcess } from "./test-support.ts";

vi.setConfig({ testTimeout: 60_000 });

const launch = (setup = "opencode", env: Record<string, string> = {}) =>
  start(setup, { WHALESHARK_TERMINAL_HOST: "detached", ...env });

const canary = { WHALESHARK_CANARY: "private-value" };

function sharedOpenCode() {
  useSessionServers("all");
  let server: ServerProcess | undefined;
  let project = "";
  const connected = async () => {
    if (!server) {
      server = await launch("opencode", canary);
      project = await addProject(await connect());
    }
    return { server, client: await connect() };
  };
  return {
    connected,
    conversation: async (mode: PermissionMode = "full-access") => {
      const { server, client } = await connected();
      return { server, client, session: await startSession(client, "opencode", project, mode) };
    },
    async restart() {
      await stop(server!);
      server = await launch("opencode", canary);
      return connect();
    },
  };
}

function sessionLog(session: string): string {
  return readFileSync(join(dataDir, "logs", "agents.log"), "utf8")
    .split("\n")
    .filter((line) => / (\S+) /.exec(line)?.[1] === session)
    .join("\n");
}

function reference(session: string) {
  const db = new DatabaseSync(join(dataDir, "server.db"), { readOnly: true });
  try {
    return db.prepare("SELECT agent_reference FROM sessions WHERE id = ?").get(session)
      ?.agent_reference as string | null;
  } finally {
    db.close();
  }
}

function passwordFor(pid: number) {
  const variable = readFileSync(`/proc/${pid}/environ`, "utf8")
    .split("\0")
    .find((name) => name.startsWith("OPENCODE_PASSWORD="));
  const password = variable?.slice("OPENCODE_PASSWORD=".length);
  if (!password || !/^[a-zA-Z0-9_-]{43}$/.test(password))
    throw new Error("Expected a 32-byte base64url password");
  return password;
}

async function ask(client: ProtocolClient, session: string, text: string, count = 1) {
  await client.client.call("sessions.send", { session, text });
  return vi.waitFor(
    async () => {
      const open = known(await timeline(client, session))
        .filter((item) => item.kind === "request")
        .filter((item) => item.outcome === "open");
      expect(open).toHaveLength(count);
      return open;
    },
    { timeout: 10000 },
  );
}

const allow: Answer = { kind: "approval", choice: "once" };
const remember: Answer = { kind: "approval", choice: "allow-session" };
const deny: Answer = { kind: "approval", choice: "reject" };
const dismiss: Answer = { kind: "question", answers: null };

function answer(client: ProtocolClient, session: string, request: string, answer: Answer) {
  return client.client.call("sessions.answer", { session, request, answer });
}

function creationTitle(session: string) {
  return JSON.parse(readFileSync(join(home, ".opencode-stand-in", reference(session)!), "utf8"))
    .title;
}

function replies(session: string) {
  return readFileSync(join(home, ".opencode-stand-in", reference(session) + ".replies"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
}

function listing() {
  return readFileSync(join(home, "listing"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as { pid: number; folder: string; config: string });
}

describe("on one server", () => {
  const shared = sharedOpenCode();
  const conversation = shared.conversation;
  test("agents.list describes OpenCode's modes and capabilities", async () => {
    const { client } = await shared.connected();
    const { agents } = await client.client.call("agents.list", {});
    expect(agents.find((agent) => agent.id === "opencode")).toMatchObject({
      id: "opencode",
      name: "OpenCode",
      canWriteTitles: false,
      setup: expect.objectContaining({ install: expect.any(Object) }),
      tools: true,
      permissionModes: [
        { mode: "ask", enforcedBy: "agent" },
        { mode: "accept-edits", enforcedBy: "agent" },
        { mode: "full-access", enforcedBy: "agent" },
      ],
      capabilities: {
        models: true,
        compact: true,
        contextUsage: true,
        limits: true,
        limitStop: true,
        spendReset: false,
        subagents: false,
        stopSubagent: false,
        relayedServers: false,
        steer: true,
        images: true,
        files: true,
        audio: false,
        commands: true,
      },
    });
  });

  test("only the first written title replaces the first words, even between turns", async () => {
    const { client, session } = await conversation();
    expect(await turn(client, session, "no-title")).toBe("done");
    expect(creationTitle(session)).toBeUndefined();
    expect((await entityData(client, "session", session)).title).toBe("no-title");
    expect(await turn(client, session, "native-title")).toBe("done");
    expect((await entityData(client, "session", session)).title).toBe("Login button colour");
    expect(sessionLog(session)).not.toMatch(/Discarded line|Later title|Wrong session/);
    await client.client.call("sessions.rename", { session, title: "Mine" });
    await turn(client, session, "native-title");
    expect((await entityData(client, "session", session)).title).toBe("Mine");
  });

  test("placeholder titles leave the listener open for a written title with the same prefix", async () => {
    const { client, session } = await conversation();
    await turn(client, session, "placeholder-titles");
    expect((await entityData(client, "session", session)).title).toBe(
      "New session - improve startup",
    );
  });

  test.each(["hello", "Mine"])(
    "a person's title %s survives a late native title",
    async (title) => {
      const { client, session } = await conversation();
      await turn(client, session, "hello");
      await client.client.call("sessions.rename", { session, title });
      await turn(client, session, "native-title");
      expect((await entityData(client, "session", session)).title).toBe(title);
    },
  );

  test("replayed titles on reconnect and resume leave the first words alone", async () => {
    const { client, session } = await conversation();
    expect(await turn(client, session, "drop-stream")).toBe("done");
    expect((await entityData(client, "session", session)).title).toBe("drop-stream");
    const next = await shared.restart();
    await turn(next, session, "native-title");
    expect((await entityData(next, "session", session)).title).toBe("drop-stream");
  });

  test("env shows the trusted folder, loopback arguments and allow-all ruleset", async () => {
    const { client, session } = await conversation();
    expect(await turn(client, session, "env")).toBe("done");
    const reply = known(await timeline(client, session)).at(-1);
    if (reply?.kind !== "agent") throw new Error("Missing env reply");
    const data = JSON.parse(reply.text);
    expect(
      JSON.stringify(data.args) ===
        JSON.stringify(["serve", "--hostname", "127.0.0.1", "--port", "0"]),
    ).toBe(true);
    expect(data.location).toEqual({ directory: folder });
    expect(data.folder).toBe(folder);
    expect(data.agent).toBe("build");
    expect(data.permissions).toEqual([{ action: "*", resource: "*", effect: "allow" }]);
    expect(data.names).toEqual(
      expect.arrayContaining(["WHALESHARK_CANARY", "HOME", "OPENCODE_PASSWORD"]),
    );
    expect(reply.text.includes("private-value")).toBe(false);
  });

  test("a tool can fail without failing its turn and a child session contributes only its parent's tool", async () => {
    const { client, session } = await conversation();
    expect(await turn(client, session, "errors")).toBe("done");
    expect(await turn(client, session, "subagent")).toBe("done");
    expect(await timeline(client, session)).toMatchObject([
      { kind: "user" },
      { kind: "tool", status: "failed", tool: { kind: "command", output: "No such file" } },
      { kind: "user" },
      { kind: "tool", status: "done", tool: { kind: "other", name: "task", output: "Result" } },
    ]);
  });

  test("requests in full-access reach a person even when the mode would allow the tool", async () => {
    const { client, session } = await conversation("full-access");
    const [permission, question] = await ask(client, session, "requests", 2);
    expect(permission.details).toEqual({
      kind: "approval",
      title: "shell",
      asks: "Run this command?",
      more: "This may show only a part of the command",
      reason: null,
      subject: { kind: "command", command: "echo test" },
      choices: [
        { id: "once", label: "Allow once", allows: true, reach: "once" },
        { id: "reject", label: "Deny", allows: false },
      ],
    });
    expect(question.details.kind).toBe("question");
    await answer(client, session, permission.request, deny);
    await answer(client, session, question.request, dismiss);
    await waitForState(client, session, "done");
    expect(replies(session)).toEqual([
      { id: "per_test", reply: "reject" },
      { id: "frm_test", reply: null },
    ]);
    expect(readdirSync(home)).toEqual([".opencode-stand-in"]);
  });

  test("OpenCode counts files and text as one value before closing a question", async () => {
    const { client, session } = await conversation();
    const [permission, question] = await ask(client, session, "requests", 2);
    await answer(client, session, permission.request, deny);
    const uploads = await Promise.all(
      ["a.txt", "b.txt"].map(
        async (name) =>
          (await client.client.upload({ name, bytes: Buffer.from(name) })).attachment.id,
      ),
    );
    const send = (chosen: string[], written: string | null) =>
      answer(client, session, question.request, {
        kind: "question",
        answers: [
          { chosen: ["Blue"], written: null },
          { chosen, written, attachments: uploads },
          { chosen: [], written: "Note" },
        ],
      });
    expect((await refusal(send([], null))).code).toBe("invalid_params");
    expect((await refusal(send(["One", "Two"], null))).code).toBe("invalid_params");
    expect(await timeline(client, session)).toContainEqual(
      expect.objectContaining({ request: question.request, outcome: "open" }),
    );
    await send(["One"], "Here");
    await waitForState(client, session, "done");
    expect(replies(session).at(-1)).toMatchObject({
      id: "frm_test",
      reply: {
        items: [
          "1",
          expect.stringMatching(/^Here\nAttached file: .*a\.txt\nAttached file: .*b\.txt$/),
        ],
      },
    });
  });

  test("another client in this session can repeat ls, but a new session and a mode change ask again", async () => {
    const { client, session } = await conversation("ask");
    const [first] = await ask(client, session, "ask-shell ls -la");
    expect(first.details).toMatchObject({
      choices: [{ id: "once" }, { id: "allow-session", words: "ls *" }, { id: "reject" }],
    });
    await answer(client, session, first.request, remember);
    await waitForState(client, session, "done");
    const other = await connect();
    expect(await turn(other, session, "ask-shell ls src")).toBe("done");
    expect(replies(session)).toEqual([
      { id: "per_test", reply: "once" },
      { id: "per_test", reply: "once" },
    ]);
    const items = known(await timeline(other, session));
    expect(items.filter((item) => item.kind === "request")).toMatchObject([
      { outcome: "answered", choice: { label: "Allow ls * for this session" } },
    ]);
    const item = items.findLast((entry) => entry.kind === "user")!.id;
    const { session: copy } = await other.client.call("sessions.copy", { session, item });
    const fresh = await conversation("ask");
    for (const id of [copy, fresh.session]) {
      const [separate] = await ask(other, id, "ask-shell ls src");
      const from = other.events.length;
      await answer(other, id, separate.request, deny);
      await waitForState(other, id, "done", from);
    }
    await other.client.call("sessions.setMode", { session, mode: "accept-edits" });
    const [again] = await ask(other, session, "ask-shell ls src");
    const from = other.events.length;
    await answer(other, session, again.request, deny);
    await waitForState(other, session, "done", from);
  });

  test("refusals, other executables, compound commands and other package scripts still need an answer", async () => {
    const { client, session } = await conversation("ask");
    async function decide(command: string, choice: Answer) {
      const [request] = await ask(client, session, "ask-shell " + command);
      const from = client.events.length;
      await answer(client, session, request.request, choice);
      await waitForState(client, session, "done", from);
    }
    await decide("ls -la", deny);
    await decide("ls src", remember);
    for (const command of [
      "PATH=./evil; ls",
      "export PATH=$PWD/evil:$PATH; ls",
      "cd pkg && ls",
      '{"command":"ls","workdir":"pkg"}',
    ])
      await decide(command, deny);
    await decide("ls; touch x", deny);
    await decide("ls && touch x", deny);
    await decide("lsother src", deny);
    await decide("npm test", remember);
    expect(await turn(client, session, "ask-shell npm test")).toBe("done");
    await decide("cd pkg && npm test", deny);
    await decide('{"command":"npm test","workdir":"pkg"}', deny);
    await decide("npm test -- extra", deny);
    await decide("npm run build", deny);
    expect(replies(session).map(({ reply }) => reply)).toEqual([
      "reject",
      "once",
      ...Array.from({ length: 7 }, () => "reject"),
      "once",
      "once",
      ...Array.from({ length: 4 }, () => "reject"),
    ]);
  });

  test("a folder approval covers ordinary ls calls only and stops at a new denial", async () => {
    const { client, session } = await conversation("ask");
    const [first] = await ask(client, session, "ask-shell ls -la");
    expect(first.details).toMatchObject({
      folderChoice: {
        path: folder,
        words: "ls * (one ls command with ordinary arguments)",
      },
    });
    await answer(client, session, first.request, { kind: "approval", choice: "allow-folder" });
    await waitForState(client, session, "done");
    const { approvals } = await client.client.call("folderApprovals.list", {});
    try {
      expect(await turn(client, session, "ask-shell ls src")).toBe("done");
      for (const command of [
        "ls; touch x",
        "ls | sort",
        "cd pkg && ls",
        '{"command":"ls","cwd":"pkg"}',
      ]) {
        const [pending] = await ask(client, session, "ask-shell " + command);
        expect(pending.details).not.toHaveProperty("folderChoice");
        const from = client.events.length;
        await answer(client, session, pending.request, deny);
        await waitForState(client, session, "done", from);
      }
      const path = join(folder, "opencode.json");
      onTestFinished(() => rmSync(path, { force: true }));
      writeFileSync(
        path,
        JSON.stringify({
          permissions: [{ action: "shell", resource: "ls private", effect: "deny" }],
        }),
      );
      expect(await turn(client, session, "ask-shell ls private")).toBe("done");
      expect((await timeline(client, session)).at(-1)).toMatchObject({ text: "Denied" });
      expect(replies(session).map(({ reply }) => reply)).toEqual([
        "once",
        "once",
        "reject",
        "reject",
        "reject",
        "reject",
      ]);
    } finally {
      await client.client.call("folderApprovals.revoke", {
        ids: approvals
          .filter(
            (row) =>
              row.agent === "opencode" &&
              row.path === folder &&
              row.rule.kind === "command" &&
              row.rule.ordinaryArguments,
          )
          .map(({ id }) => id),
      });
    }
  });

  test("changing modes makes an outstanding folder choice stale", async () => {
    const { client, session } = await conversation("ask");
    const [pending] = await ask(client, session, "ask-shell npm test");
    await client.client.call("sessions.setMode", { session, mode: "accept-edits" });
    expect(
      (
        await refusal(
          answer(client, session, pending.request, { kind: "approval", choice: "allow-folder" }),
        )
      ).code,
    ).toBe("not_allowed");
    await answer(client, session, pending.request, deny);
    await waitForState(client, session, "done");
    expect((await client.client.call("folderApprovals.list", {})).approvals).toEqual([]);
  });

  test("a new project denial still takes effect after a session approval", async () => {
    const { client, session } = await conversation("ask");
    const [first] = await ask(client, session, "ask-shell ls -la");
    await answer(client, session, first.request, remember);
    await waitForState(client, session, "done");
    const path = join(folder, "opencode.json");
    const permissions = [{ action: "shell", resource: "ls private", effect: "deny" }];
    onTestFinished(() => rmSync(path, { force: true }));
    writeFileSync(path, JSON.stringify({ permissions }));
    expect(await turn(client, session, "ask-shell ls private")).toBe("done");
    expect((await timeline(client, session)).at(-1)).toMatchObject({ text: "Denied" });
    expect(replies(session)).toEqual([{ id: "per_test", reply: "once" }]);
    expect(readFileSync(path, "utf8")).toBe(JSON.stringify({ permissions }));
  });

  test("a live switch leaves the current request open and changes the next action", async () => {
    const { client, session } = await conversation("ask");
    const [request] = await ask(client, session, "mode");
    await client.client.call("sessions.setMode", { session, mode: "full-access" });
    expect(states(client, session).at(-1)).toBe("needs-you");
    await answer(client, session, request.request, allow);
    await waitForState(client, session, "done");
    expect((await timeline(client, session)).at(-1)).toMatchObject({ text: "allow" });
    expect(await turn(client, session, "ask")).toBe("done");
    expect(replies(session)).toHaveLength(1);
  });

  test("the next accept-edits turn picks up denials added while running", async () => {
    const { client, session } = await conversation("accept-edits");
    const config = join(home, ".config", "opencode");
    mkdirSync(config, { recursive: true });
    onTestFinished(() => {
      rmSync(join(home, ".config"), { recursive: true, force: true });
      rmSync(join(folder, "opencode.json"), { force: true });
    });
    const [request] = await ask(client, session, "ask");
    const user = JSON.stringify({
      permissions: [{ action: "shell", resource: "cat notes.txt", effect: "deny" }],
    });
    writeFileSync(join(config, "opencode.json"), user);
    writeFileSync(
      join(folder, "opencode.json"),
      JSON.stringify({ permissions: [{ action: "edit", resource: "notes.txt", effect: "deny" }] }),
    );
    await answer(client, session, request.request, deny);
    await waitForState(client, session, "done");
    for (const script of ["ask", "ask-edit"]) {
      expect(await turn(client, session, script)).toBe("done");
      expect((await timeline(client, session)).at(-1)).toMatchObject({ text: "Denied" });
    }
    expect(readFileSync(join(config, "opencode.json"), "utf8")).toBe(user);
    await client.client.call("sessions.setMode", { session, mode: "full-access" });
    expect(await turn(client, session, "ask-edit")).toBe("done");
    expect((await timeline(client, session)).at(-1)).toMatchObject({ text: "Allowed" });
  });

  test("inside edits and outside edits differ, and sessions sharing the folder have independent modes", async () => {
    const { client, session } = await conversation("accept-edits");
    const { project } = await entityData(client, "session", session);
    const second = await startSession(client, "opencode", project, "ask");
    expect(await turn(client, session, "ask-edit")).toBe("done");
    expect((await timeline(client, session)).at(-1)).toMatchObject({ text: "Allowed" });
    for (const [id, path] of [
      [second, "notes.txt"],
      [session, "../other"],
      [session, "/tmp/other"],
    ]) {
      const [request] = await ask(client, id, "ask-edit " + path);
      expect(request.details).toMatchObject({ subject: { kind: "edit", changes: [{ path }] } });
      await answer(client, id, request.request, deny);
      await vi.waitFor(() => expect(states(client, id).at(-1)).toBe("done"));
    }
  });

  test("restart cancels a pending request and the next send resumes", async () => {
    const { session, client } = await conversation("ask");
    await ask(client, session, "ask");
    const saved = reference(session);
    const next = await shared.restart();
    expect(
      known(await timeline(next, session)).filter((item) => item.kind === "request"),
    ).toMatchObject([{ outcome: "cancelled" }]);
    await vi.waitFor(() => expect(replies(session)).toEqual([{ id: "per_test", reply: "reject" }]));
    expect(await turn(next, session, "history")).toBe("done");
    expect(reference(session)).toBe(saved);
  });

  test("trust changes during and between turns take effect on the next send", async () => {
    const { client, session, server } = await conversation("ask");
    const { project } = await entityData(client, "session", session);
    const [request] = await ask(client, session, "ask");
    await client.client.call("projects.setTrust", { project, trust: "untrusted" });
    await answer(client, session, request.request, allow);
    await waitForState(client, session, "done");
    expect(await turn(client, session, "trust")).toBe("error");
    expect(agentPids(server, session)).toHaveLength(1);
    await client.client.call("projects.setTrust", { project, trust: "trusted" });
    expect(await turn(client, session, "trust")).toBe("done");
    expect((await timeline(client, session)).at(-1)).toMatchObject({
      text: JSON.stringify({ folder, skip: null }),
    });
    expect(agentPids(server, session)).toHaveLength(2);
  });

  test("create in ask, switch while closed and replace the saved rules on resume", async () => {
    const { client, session } = await conversation("ask");
    const settings = join(folder, "opencode.json");
    onTestFinished(() => rmSync(settings, { force: true }));
    const deny = { action: "shell", resource: "pwd", effect: "deny" };
    writeFileSync(settings, JSON.stringify({ permissions: [deny] }));
    expect(await turn(client, session, "env")).toBe("done");
    const file = join(home, ".opencode-stand-in", reference(session) as string);
    const rules = () => JSON.parse(readFileSync(file, "utf8")).permissions;
    const edits = () => rules().some((r: { action: string }) => r.action === "edit");
    const initial = rules();
    expect(initial[0].effect).toBe("ask");
    expect(edits()).toBe(false);
    expect(initial.at(-1)).toEqual(deny);
    const updated = { ...deny, resource: "cat notes.txt" };
    writeFileSync(settings, JSON.stringify({ permissions: [updated] }));
    const next = await shared.restart();
    await next.client.call("sessions.setMode", { session, mode: "accept-edits" });
    expect(rules()).toEqual(initial);
    expect(await turn(next, session, "env")).toBe("done");
    expect(rules()[0].effect).toBe("ask");
    expect(edits()).toBe(true);
    expect(rules().at(-1)).toEqual(updated);
    writeFileSync(settings, JSON.stringify({ permissions: [deny] }));
    await next.client.call("sessions.setMode", { session, mode: "ask" });
    expect(rules().at(-1)).toEqual(deny);
  });

  test.each([
    ["loop", "Whaleshark lost touch with OpenCode's server."],
    ["denied", "OpenCode's server refused Whaleshark's password."],
  ])("%s fails the turn, closes the server and keeps the reference", async (script, error) => {
    const { server, client, session } = await conversation();
    const logged = server.stderr().length;
    expect(await turn(client, session, script)).toBe("error");
    expect((await timeline(client, session)).at(-1)).toMatchObject({ outcome: "failed", error });
    const [pid] = agentPids(server, session);
    await waitUntilGone(pid);
    if (script === "loop")
      expect(
        server
          .stderr()
          .slice(logged)
          .match(/Reconnecting to OpenCode/g),
      ).toHaveLength(5);
    const saved = reference(session);
    expect(saved).toMatch(/^ses_/);
    expect(await turn(client, session, "history")).toBe("done");
    expect((await timeline(client, session)).at(-1)).toMatchObject({ text: `Resumed ${saved}` });
  });

  test("after crash the next turn resumes without replaying earlier output", async () => {
    const { server, client, session } = await conversation();
    expect(await turn(client, session, "crash")).toBe("error");
    const [pid] = agentPids(server, session);
    await server.waitForLog(new RegExp(`The agent process ${pid} of session ${session} ended`));
    const first = await timeline(client, session);
    expect(first).toMatchObject([
      { kind: "user" },
      { kind: "agent", text: "Working…", streaming: false },
      { kind: "tool", status: "cancelled" },
      {
        kind: "turn-end",
        outcome: "failed",
        error: "The agent stopped unexpectedly with exit code 1",
      },
    ]);
    const saved = reference(session);
    expect(saved).toMatch(/^ses_/);
    expect(await turn(client, session, "history")).toBe("done");
    expect((await timeline(client, session)).slice(first.length)).toMatchObject([
      { kind: "user" },
      { kind: "agent", text: `Resumed ${saved}` },
    ]);
    expect(agentPids(server, session)).toHaveLength(2);
  });

  test("a missing conversation clears its reference and the next send starts a new one", async () => {
    const { server, client: again, session } = await conversation();
    expect(await turn(again, session, "exit")).toBe("done");
    await server.waitForLog(new RegExp(`^The agent process \\d+ of session ${session} ended`, "m"));
    const saved = reference(session) as string;
    unlinkSync(join(home, ".opencode-stand-in", saved));
    expect(await turn(again, session, "history")).toBe("error");
    expect((await timeline(again, session)).at(-1)).toMatchObject({
      outcome: "failed",
      error: conversationGoneText,
    });
    expect(reference(session)).toBeNull();
    expect(await turn(again, session, "history")).toBe("done");
    expect((await timeline(again, session)).at(-1)).toMatchObject({ text: "New session" });
    expect(reference(session)).not.toBe(saved);
  });

  test("two sessions have separate processes, passwords and timelines and stop independently", async () => {
    const { server, client, session } = await conversation();
    const project = (await entityData(client, "session", session)).project;
    const second = await startSession(client, "opencode", project);
    for (const id of [session, second])
      await client.client.call("sessions.send", { session: id, text: "slow " + id });
    await Promise.all([waitForAgentItem(client, session), waitForAgentItem(client, second)]);
    const [firstPid] = agentPids(server, session);
    const [secondPid] = agentPids(server, second);
    expect(firstPid).not.toBe(secondPid);
    expect(passwordFor(firstPid) === passwordFor(secondPid)).toBe(false);
    expect(reference(session)).not.toBe(reference(second));
    await client.client.call("sessions.stop", { session });
    expect(states(client, session).at(-1)).toBe("stopped");
    expect(states(client, second).at(-1)).toBe("working");
    expect(isRunning(secondPid)).toBe(true);
    await client.client.call("sessions.stop", { session: second });
    for (const id of [session, second]) {
      const items = await timeline(client, id);
      checkOrder(items);
      expect(items).toMatchObject([
        { kind: "user", text: "slow " + id },
        { kind: "agent", streaming: false, text: "Working…" },
        { kind: "turn-end", outcome: "stopped" },
      ]);
    }
    expect(await turn(client, session, "idle")).toBe("done");
    expect(agentPids(server, session)).toEqual([firstPid]);
  });

  test("a session from a different folder is treated as a missing conversation", async () => {
    const { server, client: again, session } = await conversation();
    expect(await turn(again, session, "exit")).toBe("done");
    await server.waitForLog(new RegExp(`^The agent process \\d+ of session ${session} ended`, "m"));
    const path = join(home, ".opencode-stand-in", reference(session) as string);
    const stored = JSON.parse(readFileSync(path, "utf8"));
    stored.location.directory = home;
    writeFileSync(path, JSON.stringify(stored));
    expect(await turn(again, session, "history")).toBe("error");
    expect(reference(session)).toBeNull();
    expect((await timeline(again, session)).at(-1)).toMatchObject({ error: conversationGoneText });
    expect(sessionLog(session).match(/\/prompt /g)).toHaveLength(1);
  });

  test("a stored model, a refused change, a concurrent mode switch and a reset on resume", async () => {
    const { client, session } = await conversation();
    const choose = (model: string | null, thinkingLevel: string | null) =>
      client.client.call("sessions.setModel", { session, model, thinkingLevel });
    await choose("test/example", "high");
    expect(await turn(client, session, "models")).toBe("done");
    expect((await timeline(client, session)).at(-1)).toMatchObject({
      model: "example",
      text: expect.stringContaining('"variant":"high"'),
    });
    expect(await refusal(choose("test/example", "refused"))).toMatchObject({
      code: "model_unavailable",
    });
    expect(await entityData(client, "session", session)).toMatchObject({
      model: "test/example",
      thinkingLevel: "high",
    });
    await client.client.call("sessions.send", { session, text: "requests" });
    await waitForOpenRequests(client, session, 2);
    await Promise.all([
      choose("test/plain", null),
      client.client.call("sessions.setMode", { session, mode: "ask" }),
    ]);
    expect(await waitForOpenRequests(client, session, 2)).toHaveLength(2);
    await client.client.call("sessions.stop", { session });
    expect(await turn(client, session, "models")).toBe("done");
    expect((await timeline(client, session)).at(-1)).toMatchObject({ model: "plain" });
    const next = await shared.restart();
    await next.client.call("sessions.setModel", { session, model: null, thinkingLevel: null });
    expect(await turn(next, session, "models")).toBe("done");
    expect((await timeline(next, session)).at(-1)).toMatchObject({
      model: "example",
      text: expect.stringContaining('"variant":"default"'),
    });
  });

  test.each(["compact", "compact-fail", "compact-hold"])(
    "compaction after %s is a single item without a user message",
    async (script) => {
      const { client, session } = await conversation();
      expect(await turn(client, session, script)).toBe("done");
      const before = await timeline(client, session);
      if (script === "compact")
        expect(before.at(-1)).toMatchObject({
          kind: "compaction",
          trigger: "auto",
          status: "done",
        });
      const from = client.events.length;
      await client.client.call("sessions.compact", { session });
      if (script === "compact-hold") {
        await vi.waitFor(
          async () =>
            expect((await timeline(client, session)).at(-1)).toMatchObject({ status: "running" }),
          { timeout: 10000 },
        );
        expect(await refusal(client.client.call("sessions.compact", { session }))).toMatchObject({
          code: "session_busy",
        });
        await client.client.call("sessions.stop", { session });
      }
      const failed = script === "compact-fail";
      const stopped = script === "compact-hold";
      await waitForState(client, session, failed ? "error" : stopped ? "stopped" : "done", from);
      const added = known((await timeline(client, session)).slice(before.length));
      expect(added.filter((i) => i.kind === "user")).toEqual([]);
      expect(added.filter((i) => i.kind === "compaction")).toMatchObject([
        {
          trigger: "manual",
          status: failed ? "failed" : stopped ? "cancelled" : "done",
          ...(failed ? { error: "Could not compact." } : {}),
        },
      ]);
      if (!failed && !stopped)
        expect((await entityData(client, "session", session)).context).toMatchObject({
          used: 321,
          limit: 4096,
        });
    },
  );

  test("commands refresh, run with arguments and clear on trust change", async () => {
    const { client, session } = await conversation();
    const commands = () => client.client.call("sessions.commands", { session });
    const { project } = await entityData(client, "session", session);
    expect(await turn(client, session, "usage")).toBe("done");
    expect(await commands()).toMatchObject({ known: true, commands: [{ name: "review" }] });
    expect(await turn(client, session, "/review one two")).toBe("done");
    expect((await timeline(client, session)).at(-1)).toMatchObject({
      text: '{"name":"review","text":"one two"}',
    });
    expect(await turn(client, session, "commands")).toBe("done");
    await vi.waitFor(async () =>
      expect(await commands()).toMatchObject({ commands: [{ name: "check" }] }),
    );
    expect(await turn(client, session, "/unknown yes")).toBe("done");
    expect((await timeline(client, session)).at(-1)).toMatchObject({ text: "Hello" });
    await client.client.call("projects.setTrust", { project, trust: "untrusted" });
    expect(await commands()).toEqual({ known: false, commands: [] });
    await client.client.call("projects.setTrust", { project, trust: "trusted" });
  });

  test("look keeps a mention, a file and an image in order on a prompt and a listed command", async () => {
    const { client, session } = await conversation();
    const png = Buffer.from("89504e470d0a1a0a", "hex");
    for (const text of ["look @notes.txt", "/review @notes.txt"]) {
      const file = await client.client.upload({
        name: "notes.txt",
        bytes: Buffer.from("unique-attachment-sea"),
      });
      const image = await client.client.upload({ name: "red.png", bytes: png });
      const from = client.events.length;
      await client.client.call("sessions.send", {
        session,
        text,
        attachments: [file.attachment.id, image.attachment.id],
      });
      await waitForState(client, session, "done", from);
      const reply = known(await timeline(client, session)).at(-1);
      if (reply?.kind !== "agent") throw new Error("Missing attachment reply");
      expect(JSON.parse(reply.text)).toMatchObject({
        text: text.replace("/review ", ""),
        files: [
          { name: "notes.txt", value: "unique-attachment-sea" },
          { name: "red.png", value: "data:image/png;base64," + png.toString("base64") },
        ],
      });
    }
    const log = readFileSync(join(dataDir, "logs", "agents.log"), "utf8");
    expect(log).not.toContain("unique-attachment-sea");
    expect(log).not.toContain(png.toString("base64"));
  });

  test("steers are taken once each, including one delivered across a reconnect", async () => {
    const { client, session } = await conversation();
    await client.client.call("sessions.send", { session, text: "steer" });
    await waitForAgentItem(client, session);
    for (const message of ["same", "reconnect"])
      await client.client.call("sessions.send", { session, text: message, delivery: "steer" });
    await waitForState(client, session, "done");
    expect(
      known(await timeline(client, session))
        .filter((i) => i.kind === "user")
        .map((i) => i.text),
    ).toEqual(["steer", "same", "reconnect"]);
    expect(sessionLog(session).match(/"type":"session.execution.started"/g)).toHaveLength(1);
    expect((await client.client.call("sessions.queue", { session })).entries).toEqual([]);
  });

  test("a pending steer survives as a follow-up a stop during requests and a shutdown during a turn", async () => {
    const { client } = await shared.connected();
    const sessions: string[] = [];
    for (const script of ["steer", "requests"]) {
      const { session } = await conversation();
      sessions.push(session);
      await client.client.call("sessions.send", { session, text: script });
      if (script === "requests") await waitForOpenRequests(client, session, 2);
      else await waitForAgentItem(client, session);
      await client.client.call("sessions.send", { session, text: "pending", delivery: "steer" });
      const file = join(home, ".opencode-stand-in", reference(session)!);
      await vi.waitFor(() => expect(JSON.parse(readFileSync(file, "utf8")).inbox).toHaveLength(1), {
        timeout: 10000,
      });
      if (script === "requests") {
        await client.client.call("sessions.stop", { session });
        expect(JSON.parse(readFileSync(file, "utf8")).inbox).toEqual([]);
        expect(replies(session)).toHaveLength(2);
      }
    }
    const next = await shared.restart();
    for (const [session, script] of [
      [sessions[0]!, "steer"],
      [sessions[1]!, "requests"],
    ]) {
      const { entries } = await next.client.call("sessions.queue", { session });
      expect(entries).toMatchObject([{ kind: "follow-up", text: "pending" }]);
      await next.client.call("sessions.unqueue", { session, entry: entries[0].id });
      expect(await turn(next, session, "history")).toBe("done");
      expect(
        known(await timeline(next, session))
          .filter((i) => i.kind === "user")
          .map((i) => i.text),
      ).toEqual([script, "history"]);
    }
  });

  test("a lost steer reply never causes automatic resubmission after restart", async () => {
    const { client } = await shared.connected();
    const lost = new Map<string, { session: string; users: string[] }>();
    for (const text of ["lost-taken", "lost-unknown"]) {
      const { session } = await conversation();
      await client.client.call("sessions.send", { session, text: "steer" });
      await waitForAgentItem(client, session);
      await client.client.call("sessions.send", { session, text, delivery: "steer" });
      await waitForState(client, session, "error");
      const users = (await timeline(client, session))
        .filter((i) => i.kind === "user")
        .map((i) => i.text);
      expect(users).toEqual(text === "lost-taken" ? ["steer", text] : ["steer"]);
      lost.set(text, { session, users });
    }
    const next = await shared.restart();
    for (const [text, { session, users }] of lost) {
      expect(await turn(next, session, "history")).toBe("done");
      const { entries } = await next.client.call("sessions.queue", { session });
      if (text === "lost-taken") expect(entries).toEqual([]);
      else {
        expect(entries).toMatchObject([{ kind: "follow-up", text }]);
        await next.client.call("sessions.unqueue", { session, entry: entries[0].id });
      }
      expect(
        (await timeline(next, session)).filter((i) => i.kind === "user").map((i) => i.text),
      ).toEqual([...users, "history"]);
    }
  });
});

describe("usage and limits on one server", () => {
  const shared = sharedOpenCode();
  const conversation = shared.conversation;
  test("usage reports only this session's assistant messages across restart and stream replay", async () => {
    const { client, session } = await conversation();
    const range = {
      since: Date.now(),
      until: Date.now() + 86400000,
      agent: "opencode",
      by: "model",
    } as const;
    expect(await turn(client, session, "usage")).toBe("done");
    const report = await client.client.call("usage.report", range);
    expect(report.totals).toMatchObject({
      turns: 1,
      input: 30,
      output: 15,
      cacheRead: 12,
      cacheWrite: 3,
      reportedCostMicros: 6,
    });
    expect(report.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          model: "test/example",
          input: 20,
          reportedCostMicros: 6,
          priced: "reported",
        }),
        expect.objectContaining({
          model: "test/plain",
          input: 10,
          reportedCostMicros: 0,
          priced: "reported",
        }),
      ]),
    );
    const resumed = await shared.restart();
    expect(await turn(resumed, session, "usage replay")).toBe("done");
    expect((await resumed.client.call("usage.report", range)).totals).toMatchObject({
      turns: 2,
      input: 61,
      output: 25,
      reportedCostMicros: 12,
    });
  });

  test("an unexpected exit keeps the last reported step", async () => {
    const { client, session } = await conversation();
    const since = Date.now();
    expect(await turn(client, session, "usage crash")).toBe("error");
    const report = await client.client.call("usage.report", {
      since,
      until: Date.now() + 1,
      by: "model",
    });
    expect(report.rows).toMatchObject([
      { model: "test/example", turns: 1, input: 10, reportedCostMicros: 3 },
    ]);
  });

  test("manual compaction preserves a limit stop during compact-quota", async () => {
    const { client, session } = await conversation();
    expect(await turn(client, session, "compact-quota")).toBe("done");
    const from = client.events.length;
    const start = Date.now();
    await client.client.call("sessions.compact", { session });
    await waitForState(client, session, "error", from);
    const end = (await timeline(client, session)).findLast((item) => item.kind === "turn-end");
    const { limitWait } = await entityData(client, "session", session);
    expect(end).toMatchObject({
      outcome: "failed",
      error: "Usage limit reached.",
      limit: { resetsAt: limitWait?.resetsAt },
    });
    expect(limitWait?.resetsAt).toBeGreaterThanOrEqual(start + 600_000);
    expect(limitWait?.resetsAt).toBeLessThanOrEqual(Date.now() + 600_000);
  });

  test("live and recovered quota failures keep only the structured reset and a scrubbed message", async () => {
    const { client, session } = await conversation();
    for (const arg of ["reset", "unknown", "recover-reset", "recover", "ordinary"]) {
      const start = Date.now();
      expect(await turn(client, session, "limit-stop " + arg)).toBe("error");
      const end = (await timeline(client, session)).findLast((item) => item.kind === "turn-end");
      expect(end).toMatchObject({
        kind: "turn-end",
        outcome: "failed",
        error: "Usage limit reached. [hidden]",
      });
      const { limitWait } = await entityData(client, "session", session);
      if (arg === "ordinary") {
        expect(end).not.toHaveProperty("limit");
        expect(limitWait).toBeNull();
        continue;
      }
      if (arg.endsWith("reset")) {
        expect(limitWait?.resetsAt).toBeGreaterThanOrEqual(start + 600_000);
        expect(limitWait?.resetsAt).toBeLessThanOrEqual(Date.now() + 600_000);
      } else expect(limitWait?.resetsAt).toBeNull();
      expect(end).toMatchObject({ limit: { resetsAt: limitWait?.resetsAt } });
    }
    expect(readFileSync(join(dataDir, "logs", "agents.log"), "utf8")).not.toContain(
      "private quota response",
    );
  });
});

describe("on its own server", () => {
  useSessionServers();

  async function conversation(setup = "opencode") {
    const server = await launch(setup);
    const client = await connect();
    const session = await startSession(client, "opencode", undefined, "full-access");
    return { server, client, session };
  }

  test.each([false, true])(
    "a pending copy stays in the project after its source moves to a worktree (start anew: %s)",
    async (anew) => {
      const env = testGitEnvironment(root);
      initRepository(env, folder);
      write(folder, "file", "first");
      commitAll(env, folder);
      const { client, session } = await conversation();
      expect(await turn(client, session, "idle")).toBe("done");
      const item = known(await timeline(client, session)).find(
        (entry) => entry.kind === "user",
      )!.id;
      const { session: copy } = await client.client.call("sessions.copy", { session, item });
      write(folder, "file", "second");
      await client.client.call("sessions.moveToWorktree", { session, branch: "new" });
      expect(await turn(client, session, "history")).toBe("done");
      const original = reference(session)!;
      if (anew) {
        await client.client.call("sessions.switchAgent", {
          session,
          agent: "opencode",
          giveSummary: false,
        });
        expect(reference(session)).toBeNull();
      }
      expect(await turn(client, copy, "history")).toBe("done");
      const where = (id: string) =>
        JSON.parse(readFileSync(join(home, ".opencode-stand-in", id), "utf8")).location.directory;
      expect(where(reference(copy)!)).toBe(folder);
      expect(where(original)).toBe(
        (await client.client.call("sessions.worktree", { session })).sessionFolder,
      );
    },
  );

  test.each(["worktree", "renamed folder", "new folder", "empty folder after a rename"])(
    "resumes the conversation after moving to another %s",
    async (target) => {
      const env = testGitEnvironment(root);
      initRepository(env, folder);
      write(folder, "file", "first");
      commitAll(env, folder);
      const server = await launch();
      const client = await connect();
      const project = target === "new folder" ? "no-folder" : await addProject(client);
      const session = await startSession(client, "opencode", project, "full-access");
      if (target === "new folder")
        await client.client.call("projects.setTrust", {
          project: (await entityData(client, "session", session)).project,
          trust: "trusted",
        });
      expect(await turn(client, session, "idle")).toBe("done");
      const saved = reference(session)!;
      let path = folder + "-new";
      if (target === "worktree") {
        write(folder, "file", "second");
        await client.client.call("sessions.moveToWorktree", { session, branch: "new" });
        path = (await client.client.call("sessions.worktree", { session })).sessionFolder;
      } else if (target === "new folder") {
        path = (
          await client.client.call("projects.create", { session, name: "Notes", parent: folder })
        ).project.path;
      } else {
        renameSync(folder, path);
        expect((await client.client.call("projects.relocate", { project, path })).warning).toBe("");
      }
      await stop(server);
      await launch();
      const next = await connect();
      if (target === "empty folder after a rename") {
        renameSync(path, path + "-gone");
        const { project: fresh } = await next.client.call("sessions.continueWithoutFolder", {
          session,
          project,
        });
        await next.client.call("projects.setTrust", { project: fresh, trust: "trusted" });
        path = (await entityData(next, "project", fresh)).path;
      }
      expect(await turn(next, session, "history")).toBe("done");
      expect(reference(session)).toBe(saved);
      expect((await timeline(next, session)).at(-1)).toMatchObject({ text: `Resumed ${saved}` });
      expect(
        JSON.parse(readFileSync(join(home, ".opencode-stand-in", saved), "utf8")).location,
      ).toEqual({ directory: path });
    },
  );

  test("selecting a writer before the native title arrives keeps the first words", async () => {
    const { client, session } = await conversation("opencode-writer");
    await turn(client, session, "no-title");
    await client.client.call("settings.update", {
      titleWriter: { agent: "claudecode", model: null, thinkingLevel: null },
    });
    await turn(client, session, "native-title");
    expect((await entityData(client, "session", session)).title).toBe("no-title");
  });

  test("a configured writer supplies the title and OpenCode receives only the first words", async () => {
    const { client, session } = await conversation("opencode-writer");
    await client.client.call("settings.update", {
      titleWriter: { agent: "claudecode", model: null, thinkingLevel: null },
    });
    expect(await turn(client, session, "native-title")).toBe("done");
    expect(creationTitle(session)).toBe("native-title");
    await expect
      .poll(async () => (await entityData(client, "session", session)).title, { timeout: 10000 })
      .toBe("Task native-title");
    await client.client.call("settings.update", { titleWriter: null });
    await turn(client, session, "native-title");
    expect((await entityData(client, "session", session)).title).toBe("Task native-title");
  });

  test("production lists OpenCode and starts an idle session with only the version available", async () => {
    const shell = join(root, "login-shell");
    writeFileSync(shell, '#!/bin/sh\nexec /bin/sh -c "$3"\n', { mode: 0o700 });
    const bin = join(home, ".opencode", "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(
      join(bin, "opencode"),
      '#!/bin/sh\n[ "$1" = --version ] && echo "opencode v2.5.1"\n',
      { mode: 0o700 },
    );
    const tools = join(root, "tools");
    mkdirSync(tools);
    symlinkSync("/usr/bin/env", join(tools, "env"));
    const server = await launch("production", { SHELL: shell, PATH: tools });
    const client = await connect();
    const { agents } = await client.client.call("agents.list", {});
    expect(agents.find((agent) => agent.id === "opencode")).toMatchObject({
      state: "ready",
      version: "2.5.1",
    });
    const session = await startSession(client, "opencode");
    expect(states(client, session)).toEqual(["idle"]);
    expect(agentPids(server, session)).toEqual([]);
  });

  test("the private password stays out of arguments, replies, logs and all stored files", async () => {
    const { server, client, session } = await conversation();
    expect(await turn(client, session, "default")).toBe("done");
    const [pid] = agentPids(server, session);
    const password = passwordFor(pid);
    const credential = Buffer.from("opencode:" + password).toString("base64");
    const escaped = Array.from(
      password,
      (char) => "\\u" + char.charCodeAt(0).toString(16).padStart(4, "0"),
    ).join("");
    const leaked = (bytes: Buffer | string) =>
      [password, credential, escaped, password.slice(0, 20), password.slice(20)].some((value) =>
        bytes.includes(value),
      );
    expect(leaked(readFileSync(`/proc/${pid}/cmdline`))).toBe(false);
    expect(await turn(client, session, "echoes")).toBe("done");
    const echo = known(await timeline(client, session)).slice(-2);
    expect(echo.some((item) => item.kind === "agent" && item.text === "[hidden]")).toBe(true);
    expect(
      echo.some(
        (item) =>
          item.kind === "tool" &&
          item.tool.kind === "other" &&
          item.tool.input === '{"[hidden]":true}',
      ),
    ).toBe(true);
    expect(await turn(client, session, "secret")).toBe("error");
    const items = await timeline(client, session);
    expect(leaked(JSON.stringify(items))).toBe(false);
    expect(items.at(-1)).toMatchObject({ error: "Rejected [hidden] and [hidden]" });
    await stop(server);
    expect(leaked(server.stderr() + server.stdout())).toBe(false);
    expect(
      readFileSync(join(dataDir, "logs", "agents.log"), "utf8").includes("stderr: key [hidden]"),
    ).toBe(true);
    for (const dir of [dataDir, home]) {
      for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
        expect(leaked(entry.name)).toBe(false);
        if (entry.isFile())
          expect(leaked(readFileSync(join(entry.parentPath, entry.name)))).toBe(false);
      }
    }
    expect(
      readFileSync(join(dataDir, "logs", "agents.log"), "utf8").includes(
        "stderr: echo [hidden] and [hidden]",
      ),
    ).toBe(true);
  });

  test("a mode OpenCode refuses narrows the modes, and a failed switch does not", async () => {
    await launch();
    const client = await connect();
    const project = await addProject(client);
    for (const [script, code, kept] of [
      ["fail-mode", "agent_unavailable", true],
      ["refuse-mode", "mode_unavailable", false],
    ] as const) {
      const session = await startSession(client, "opencode", project, "full-access");
      await turn(client, session, script);
      expect(
        await refusal(client.client.call("sessions.setMode", { session, mode: "ask" })),
      ).toMatchObject({ code });
      const { agents } = await client.client.call("agents.list", {});
      expect(agents[0].permissionModes?.some((m) => m.mode === "ask")).toBe(kept);
    }
  });

  test("stop and shutdown end a starting process even when it ignores EOF and SIGTERM", async () => {
    const server = await launch("opencode-starting");
    const client = await connect();
    const project = await addProject(client);
    for (const action of ["stop", "shutdown"]) {
      rmSync(join(home, "starting-pid"), { force: true });
      const session = await startSession(client, "opencode", project);
      await client.client.call("sessions.send", { session, text: "deaf" });
      await vi.waitFor(
        () => expect(Number(readFileSync(join(home, "starting-pid"), "utf8"))).toBeGreaterThan(0),
        { timeout: 10000 },
      );
      const [pid] = agentPids(server, session);
      try {
        if (action === "stop") {
          await client.client.call("sessions.stop", { session });
          expect(states(client, session).at(-1)).toBe("stopped");
        } else await stop(server);
        expect(isRunning(pid)).toBe(false);
        expect(server.stderr()).toContain("agent process group " + pid);
      } finally {
        if (isRunning(pid)) process.kill(pid, "SIGKILL");
      }
    }
  });

  test("one private model listing is shared, leaves no history and ends with its folder", async () => {
    await launch();
    const { client } = await connect();
    const list = () => client.call("agents.models", { agent: "opencode" });
    const first = await list();
    expect(await list()).toEqual(first);
    expect(first.models).toMatchObject([
      {
        id: "test/example",
        description: null,
        provider: "Test Cloud",
        default: true,
        thinkingLevels: [{ id: "low" }, { id: "high" }, { id: "refused" }],
        defaultThinkingLevel: null,
      },
      { id: "test/plain", provider: "Test Cloud", default: false, thinkingLevels: [] },
    ]);
    const [record] = listing();
    expect(new Set(listing().map(({ pid }) => pid))).toEqual(new Set([record.pid]));
    expect(isRunning(record.pid)).toBe(false);
    expect(() => readdirSync(record.folder)).toThrow();
    expect(JSON.parse(record.config)).toMatchObject({
      plugins: [],
      policies: [{ action: "mcp.use", effect: "deny", resource: "*" }],
    });
    expect(readdirSync(home)).toEqual(["listing"]);
  });

  test("without safe cancellation only follow-ups are offered", async () => {
    await launch("opencode-no-steer");
    const client = await connect();
    const session = await startSession(client, "opencode");
    await client.client.call("sessions.send", { session, text: "steer" });
    expect(
      await refusal(
        client.client.call("sessions.send", { session, text: "next", delivery: "steer" }),
      ),
    ).toMatchObject({ code: "unsupported" });
    await client.client.call("sessions.send", { session, text: "next", delivery: "queue" });
    await client.client.call("sessions.stop", { session });
    expect((await client.client.call("sessions.queue", { session })).entries).toMatchObject([
      { kind: "follow-up" },
    ]);
  });
});
