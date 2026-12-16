import { describe, expect, test, vi } from "vite-plus/test";
import { acpTexts } from "./acp-texts.ts";
import {
  addedPath,
  addedText,
  afterToolText,
  askText,
  authErrorText,
  beforeToolText,
  closingText,
  commandOutput,
  crashText,
  defaultText,
  failedCommandOutput,
  failedOtherText,
  floodBytes,
  floodOutput,
  fetchText,
  firstMessage,
  historyText,
  lateText,
  malformedText,
  malformedWriteText,
  modeRefusedPromptText,
  modeRefusedText,
  modifiedPath,
  neverAddedText,
  neverAddedTitle,
  noticeDescription,
  noticeTitle,
  otherText,
  promptErrorText,
  searchText,
  secondMessage,
  startupErrorText,
  subagentText,
  thinkText,
  thoughtPieces,
} from "./acp-stand-in-scripts.ts";
import { clientCapabilities } from "./acp.ts";
import type { AcpHooks } from "./acp-hooks.ts";
import { copilot } from "./copilot.ts";
import { antigravity } from "./antigravity.ts";
import { acpTest } from "./test-acp-hooks.ts";
import {
  agentText,
  begin,
  chooseStartScript,
  hookSets,
  lastAgentText,
  rawEntries,
  releaseStartScript,
  sentMethods,
  standInSessions,
  waitUntilGroupGone,
} from "./acp-server-support.ts";
import {
  addProject,
  agentPids,
  checkOrder,
  connect,
  folder,
  kinds,
  known,
  refusal,
  sleep,
  startSession,
  states,
  timeline,
  turn,
  useSessionServers,
  waitForAgentItem,
  waitForOpenRequests,
  waitForState,
  waitUntilGone,
} from "./test-session-server.ts";
import { residentBytes, withTimeout, type ProtocolClient } from "./test-support.ts";
import { maxItemBytes } from "@whaleshark/protocol";

vi.setConfig({ testTimeout: 60_000 });

useSessionServers();

describe.each(hookSets)("a turn of $name", (hooks) => {
  test("default goes working then done, and the timeline holds the user's message and every item in its final version", async () => {
    await begin();
    const client = await connect();
    const session = await startSession(client, hooks.id);
    expect(states(client, session)).toEqual(["idle"]);

    expect(await turn(client, session, "default")).toBe("done");
    expect(states(client, session)).toEqual(["idle", "working", "done"]);

    const items = await timeline(client, session);
    checkOrder(items);
    expect(kinds(items)).toEqual([
      "user",
      "thinking",
      "agent",
      "tool:command",
      "tool:edit",
      "tool:edit",
      "tool:read",
      "tool:search",
      "tool:fetch",
      "tool:other",
      "tool:other",
      "agent",
    ]);
    const [
      user,
      thinking,
      message,
      command,
      added,
      modified,
      read,
      search,
      fetch,
      think,
      other,
      end,
    ] = known(items);
    expect(user).toMatchObject({ kind: "user", text: "default" });
    expect(thinking).toMatchObject({ text: thoughtPieces.join(""), streaming: false });
    expect(message).toMatchObject({
      author: hooks.name,
      model: hooks === antigravity ? "Model gemini-4-neon" : null,
      text: defaultText.join(""),
      streaming: false,
    });
    expect(command).toMatchObject({
      status: "done",
      tool: { kind: "command", command: "pnpm test", output: commandOutput, exitCode: 0 },
    });
    expect(added).toMatchObject({
      status: "done",
      tool: {
        kind: "edit",
        changes: [
          {
            change: "added",
            path: addedPath,
            hunks: [
              {
                oldStart: 0,
                newStart: 1,
                lines: [{ kind: "added", text: addedText.trimEnd() }],
              },
            ],
          },
        ],
      },
    });
    expect(modified).toMatchObject({
      status: "done",
      tool: {
        kind: "edit",
        changes: [
          {
            change: "modified",
            path: modifiedPath,
            hunks: [
              {
                lines: [
                  { kind: "context", text: "export function names(listing) {" },
                  { kind: "removed", text: "  return listing;" },
                  { kind: "added", text: "  return listing.map(trim);" },
                  { kind: "context", text: "}" },
                ],
              },
            ],
          },
        ],
      },
    });
    expect(read).toMatchObject({
      status: "done",
      tool: { kind: "read", path: modifiedPath, lines: null },
    });
    expect(search).toMatchObject({
      status: "done",
      tool: { kind: "search", query: "TODO", path: null, output: searchText },
    });
    expect(fetch).toMatchObject({
      status: "done",
      tool: { kind: "fetch", url: "https://example.com/docs", output: fetchText },
    });
    expect(think).toMatchObject({
      status: "done",
      tool: { kind: "other", name: "Think about the order", output: thinkText },
    });
    expect(other).toMatchObject({
      status: "done",
      tool: {
        kind: "other",
        name: "lookup",
        summary: "Look a note up",
        input: JSON.stringify({ query: "stand-in" }),
        output: JSON.stringify({ text: otherText }),
      },
    });
    expect(end).toMatchObject({ author: hooks.name, text: closingText, streaming: false });
  });
});

async function openSession(hooks: AcpHooks, setup = "acp", env: Record<string, string> = {}) {
  const server = await begin(setup, env);
  const client = await connect();
  const session = await startSession(client, hooks.id);
  return { server, client, session };
}

async function itemsOf(client: ProtocolClient, session: string) {
  return known(await timeline(client, session));
}

describe("the scripts of the stand-in with Antigravity", () => {
  const hooks = antigravity;
  const name = hooks.name;

  test("messages: four agent items, told apart by their id and by a tool call between them", async () => {
    const { client, session } = await openSession(hooks);
    expect(await turn(client, session, "messages")).toBe("done");
    const items = await itemsOf(client, session);
    checkOrder(items);
    expect(kinds(items)).toEqual(["user", "agent", "agent", "agent", "tool:command", "agent"]);
    const texts = items.filter((item) => item.kind === "agent").map(agentText);
    expect(texts).toEqual([
      firstMessage.join(""),
      secondMessage.join(""),
      beforeToolText,
      afterToolText,
    ]);
    for (const item of items) {
      if (item.kind === "agent") expect(item).toMatchObject({ author: name, streaming: false });
    }
  });

  test("errors: a failed command and a failed tool are failed, and the turn ends normally", async () => {
    const { client, session } = await openSession(hooks);
    expect(await turn(client, session, "errors")).toBe("done");
    const items = await itemsOf(client, session);
    expect(kinds(items)).toEqual(["user", "tool:command", "tool:other"]);
    expect(items[1]).toMatchObject({
      status: "failed",
      tool: { command: "pnpm build", output: failedCommandOutput, exitCode: 1 },
    });
    expect(items[2]).toMatchObject({
      status: "failed",
      tool: { name: "lookup", output: failedOtherText },
    });
  });

  test("nodelta: each tool item is added once and is final, and an update for a tool call never added adds it", async () => {
    const { client, session } = await openSession(hooks);
    expect(await turn(client, session, "nodelta")).toBe("done");
    const items = await itemsOf(client, session);
    expect(kinds(items)).toEqual(["user", "tool:command", "tool:read", "tool:other"]);
    for (const item of items.slice(1)) {
      expect(item).toMatchObject({ kind: "tool", status: "done" });
      expect(item.rev).toBe(item.seq);
    }
    expect(items[1]).toMatchObject({
      tool: { command: "pnpm test", output: commandOutput, exitCode: 0 },
    });
    expect(items[2]).toMatchObject({ tool: { path: modifiedPath } });
    expect(items[3]).toMatchObject({ tool: { name: neverAddedTitle, output: neverAddedText } });
  });

  test("notice: a notice item with the title and the description on a new line", async () => {
    const { client, session } = await openSession(hooks);
    expect(await turn(client, session, "notice")).toBe("done");
    const items = await itemsOf(client, session);
    expect(kinds(items)).toEqual(["user", "notice"]);
    expect(items[1]).toMatchObject({ text: `${noticeTitle}\n${noticeDescription}` });
  });

  test("subagent: nothing of the other session is shown", async () => {
    const { client, session } = await openSession(hooks);
    expect(await turn(client, session, "subagent")).toBe("done");
    const items = await itemsOf(client, session);
    expect(kinds(items)).toEqual(["user"]);
    expect(JSON.stringify(items)).not.toContain(subagentText);
  });

  const unknownReason = "x".repeat(100);

  test.each([
    ["max_tokens", acpTexts.maxTokens(name)],
    ["max_turn_requests", acpTexts.maxTurnRequests(name)],
    ["refusal", acpTexts.refusal(name)],
    [unknownReason, acpTexts.unknownStopReason(name)],
  ])("reasons %s: the turn fails with its text", async (reason, text) => {
    const { server, client, session } = await openSession(hooks);
    expect(await turn(client, session, `reasons ${reason}`)).toBe("error");
    const items = await itemsOf(client, session);
    expect(kinds(items)).toEqual(["user", "turn-end"]);
    expect(items[1]).toMatchObject({ outcome: "failed", error: text });
    if (reason === unknownReason) {
      expect(server.stderr()).toContain("for a reason it did not name");
      expect(server.stderr()).toContain("x".repeat(40));
      expect(server.stderr()).not.toContain("x".repeat(65));
    }
  });

  test("reasons cancelled: the turn is interrupted and the session is stopped", async () => {
    const { client, session } = await openSession(hooks);
    expect(await turn(client, session, "reasons cancelled")).toBe("stopped");
    const items = await itemsOf(client, session);
    expect(items.at(-1)).toMatchObject({ kind: "turn-end", outcome: "interrupted" });
  });

  test("prompt-error: the turn fails with the agent's text, and with auth with the signed-out text", async () => {
    const { client, session } = await openSession(hooks);
    expect(await turn(client, session, "prompt-error")).toBe("error");
    expect((await itemsOf(client, session)).at(-1)).toMatchObject({
      kind: "turn-end",
      outcome: "failed",
      error: promptErrorText,
    });
    expect(await turn(client, session, "prompt-error auth")).toBe("error");
    const last = (await itemsOf(client, session)).at(-1);
    expect(last).toMatchObject({ kind: "turn-end", outcome: "failed" });
    expect(JSON.stringify(last)).toContain(acpTexts.signedOutTurn(name));
    expect(JSON.stringify(last)).not.toContain(authErrorText);
  });

  test("auth: the turn fails with the signed-out text, and the process is gone", async () => {
    const { server, client, session } = await openSession(hooks);
    chooseStartScript("auth");
    expect(await turn(client, session, "default")).toBe("error");
    const items = await itemsOf(client, session);
    expect(kinds(items)).toEqual(["user", "turn-end"]);
    expect(items[1]).toMatchObject({ outcome: "failed", error: acpTexts.signedOutTurn(name) });
    expect(JSON.stringify(items)).not.toContain(authErrorText);
    await waitUntilGone(agentPids(server, session)[0] as number);
  });

  test("startup: the turn fails with the agent's text, nothing else is added, and the next send starts a new process", async () => {
    const { server, client, session } = await openSession(hooks);
    chooseStartScript("startup");
    expect(await turn(client, session, "default")).toBe("error");
    const items = await itemsOf(client, session);
    expect(kinds(items)).toEqual(["user", "turn-end"]);
    expect(items[1]).toMatchObject({ outcome: "failed", error: startupErrorText });
    await waitUntilGone(agentPids(server, session)[0] as number);
    expect(await client.client.call("ping", {})).toEqual({});

    chooseStartScript("none");
    expect(await turn(client, session, "history")).toBe("done");
    expect(new Set(agentPids(server, session)).size).toBe(2);
    expect(lastAgentText(await itemsOf(client, session))).toBe(historyText(0));
    expect(server.stderr()).not.toContain(`Dropped an event of session ${session}`);
  });

  test("version2: the turn fails with the protocol version text, and the process is gone", async () => {
    const { server, client, session } = await openSession(hooks);
    chooseStartScript("version2");
    expect(await turn(client, session, "default")).toBe("error");
    const items = await itemsOf(client, session);
    expect(kinds(items)).toEqual(["user", "turn-end"]);
    expect(items[1]).toMatchObject({ outcome: "failed", error: acpTexts.protocolVersion(name) });
    await waitUntilGone(agentPids(server, session)[0] as number);
  });

  test("crash: the command is cancelled, the turn failed, the server serves on, and the next send resumes in a new process", async () => {
    const { server, client, session } = await openSession(hooks);
    expect(await turn(client, session, "crash")).toBe("error");
    const items = await itemsOf(client, session);
    expect(kinds(items)).toEqual(["user", "agent", "tool:command", "turn-end"]);
    expect(items[1]).toMatchObject({ text: crashText, streaming: false });
    expect(items[2]).toMatchObject({ status: "cancelled", tool: { command: "pnpm build" } });
    expect(items[3]).toMatchObject({
      outcome: "failed",
      error: "The agent stopped unexpectedly with exit code 1",
    });
    expect(await client.client.call("ping", {})).toEqual({});
    expect(standInSessions()).toHaveLength(1);

    expect(await turn(client, session, "history")).toBe("done");
    expect(new Set(agentPids(server, session)).size).toBe(2);
    expect(standInSessions()).toHaveLength(1);
    expect(lastAgentText(await itemsOf(client, session))).toBe(historyText(0));
  });

  test("late: the turn ends normally, the two chunks are not shown, and one log line gives the count", async () => {
    const { server, client, session } = await openSession(hooks);
    expect(await turn(client, session, "late marked")).toBe("done");
    await server.waitForLog(
      new RegExp(
        `^Dropped an event of session ${session}: a line from the agent that is not JSON$`,
        "m",
      ),
    );
    const items = await itemsOf(client, session);
    expect(kinds(items)).toEqual(["user", "agent"]);
    expect(JSON.stringify(items)).not.toContain(lateText[0]);
    expect(server.stderr()).not.toContain("updates came after the turn ended");

    expect(await turn(client, session, "history")).toBe("done");
    const logged = server
      .stderr()
      .match(
        new RegExp(
          `^2 updates came after the turn ended and were dropped in session ${session}$`,
          "gm",
        ),
      );
    expect(logged).toHaveLength(1);
    expect(JSON.stringify(await itemsOf(client, session))).not.toContain(lateText[1]);
  });

  test("late: with the next message queued, the chunks enter neither turn", async () => {
    const { server, client, session } = await openSession(hooks);
    await client.client.call("sessions.send", { session, text: "late marked held" });
    await waitForAgentItem(client, session);
    const from = client.events.length;
    await client.client.call("sessions.send", { session, text: "history", delivery: "queue" });
    releaseStartScript();
    await server.waitForLog(
      new RegExp(
        `^2 updates came after the turn ended and were dropped in session ${session}$`,
        "m",
      ),
    );
    await vi.waitFor(() => expect(states(client, session, from).at(-1)).toBe("done"), {
      timeout: 10_000,
    });
    const items = await itemsOf(client, session);
    expect(kinds(items)).toEqual(["user", "agent", "user", "agent"]);
    expect(lastAgentText(items)).toBe(historyText(1));
    for (const text of lateText) expect(JSON.stringify(items)).not.toContain(text);
  });

  test("ask: the stand-in is answered with allow_once, and the tool runs", async () => {
    const { server, client, session } = await openSession(hooks);
    expect(await turn(client, session, "ask")).toBe("done");
    const items = await itemsOf(client, session);
    expect(kinds(items)).toEqual(["user", "tool:command", "agent"]);
    expect(items[1]).toMatchObject({ status: "done", tool: { exitCode: 0 } });
    expect(agentText(items[2])).toBe(askText("allow_once"));
    expect(server.stderr()).not.toContain("asked for a permission");
  });

  test("ask with only allow_always and reject_once: reject_once is chosen, the tool is declined, and a notice is added", async () => {
    const { server, client, session } = await openSession(hooks);
    expect(await turn(client, session, "ask allow_always,reject_once")).toBe("done");
    const items = await itemsOf(client, session);
    expect(kinds(items)).toEqual(["user", "tool:command", "notice", "agent"]);
    expect(items[1]).toMatchObject({ status: "declined" });
    expect(items[2]).toMatchObject({ text: acpTexts.permissionNotGranted(name) });
    expect(agentText(items[3])).toBe(askText("reject_once"));
    expect(server.stderr()).toContain(
      `asked for a permission with no allow-once option in session ${session}`,
    );
  });

  test("ask with only always options: the request is cancelled, never answered with an always option", async () => {
    const { client, session } = await openSession(hooks);
    expect(await turn(client, session, "ask allow_always,reject_always")).toBe("done");
    const items = await itemsOf(client, session);
    expect(agentText(items.at(-1))).toBe(askText("cancelled"));
    expect(items.some((item) => item.kind === "notice")).toBe(true);
  });

  test("malformed: the valid text is shown, the turn ends normally, and each broken line is logged once", async () => {
    const { server, client, session } = await openSession(hooks);
    expect(await turn(client, session, "malformed")).toBe("done");
    const items = await itemsOf(client, session);
    expect(kinds(items)).toEqual(["user", "tool:other", "agent", "agent"]);
    expect(items[1]).toMatchObject({ status: "failed", tool: { name: "", output: null } });
    expect(items.filter((item) => item.kind === "agent").map(agentText)).toEqual([
      malformedText,
      malformedWriteText(-32601),
    ]);
    const logged = server
      .stderr()
      .split("\n")
      .filter(
        (line) => line.includes(session) && /^(Dropped an event|Refused a request)/u.test(line),
      );
    expect(logged).toEqual([
      `Dropped an event of session ${session}: a line from the agent that is not JSON`,
      `Dropped an event of session ${session}: an update of an unknown type`,
      `Dropped an event of session ${session}: a content block that could not be read`,
      `Dropped an event of session ${session}: a response to a request that was not sent or is answered already`,
      `Refused a request of the agent: "fs/write_text_file" in session ${session}`,
      `Dropped an event of session ${session}: a line from the agent over 16 MiB`,
    ]);
    const raw = rawEntries(session);
    expect(raw).toContain("(a line over 16 MiB was left out)");
    expect(raw.some((entry) => entry.includes("x".repeat(1000)))).toBe(false);
    expect(await client.client.call("ping", {})).toEqual({});
  });

  test("env: the stand-in runs in the session's folder with the hook set's arguments only, and was offered no file system, terminal or terminal sign-in", async () => {
    const { server, client, session } = await openSession(hooks, "acp", {
      WHALESHARK_CANARY: "canary-value-4711",
    });
    expect(await turn(client, session, "env")).toBe("done");
    const text = lastAgentText(await itemsOf(client, session));
    const [names = "", afterNames = ""] = text.split("\ncwd: ");
    const [cwd = "", afterCwd = ""] = afterNames.split("\nargs: ");
    const [args = "", afterArgs = ""] = afterCwd.split("\ninitialize: ");
    const [initialize = "", mode = ""] = afterArgs.split("\nmode: ");
    expect(names.split("\n")).toEqual(
      expect.arrayContaining(["HOME", "PATH", "WHALESHARK_CANARY"]),
    );
    expect(cwd).toBe(folder);
    expect(args).toBe(hooks.args.join(" "));
    const offered = JSON.parse(initialize) as {
      protocolVersion: number;
      clientInfo: { name: string; title: string };
      clientCapabilities: typeof clientCapabilities;
    };
    expect(offered.protocolVersion).toBe(1);
    expect(offered.clientInfo).toMatchObject({ name: "whaleshark", title: "Whaleshark" });
    expect(offered.clientCapabilities).toEqual({
      ...clientCapabilities,
      session: { ...clientCapabilities.session, promptSuggestions: {} },
      ...(hooks.clientMeta && { _meta: hooks.clientMeta }),
    });
    expect(offered.clientCapabilities.fs).toEqual({ readTextFile: false, writeTextFile: false });
    expect(offered.clientCapabilities.terminal).toBe(false);
    expect(offered.clientCapabilities.auth).toEqual({ terminal: false });
    expect(mode).toBe("default");
    expect(text).not.toContain("canary-value-4711");
    expect(server.stderr()).not.toContain("canary-value-4711");
    expect(sentMethods(session)).toEqual(
      expect.arrayContaining(["initialize", "session/new", "session/prompt"]),
    );
  });

  test("silent: the turn fails after 30 seconds with the text that the agent did not answer, and the process is gone", async () => {
    const { server, client, session } = await openSession(hooks);
    chooseStartScript("silent");
    const from = client.events.length;
    const sent = Date.now();
    await client.client.call("sessions.send", { session, text: "default" });
    await waitForState(client, session, "error", from, 60_000);
    const took = Date.now() - sent;
    expect(took).toBeGreaterThanOrEqual(29_000);
    expect(took).toBeLessThan(50_000);
    const items = await itemsOf(client, session);
    expect(kinds(items)).toEqual(["user", "turn-end"]);
    expect(items[1]).toMatchObject({ outcome: "failed", error: acpTexts.didNotAnswer(name) });
    expect(server.stderr()).toContain(`did not take session/new in session ${session}`);
    await waitUntilGroupGone(agentPids(server, session)[0] as number);
    expect(await client.client.call("ping", {})).toEqual({});
  });

  test("the server's log holds no message text, tool input or output, environment value or sign-in output", async () => {
    const { server, client, session } = await openSession(hooks, "acp", {
      WHALESHARK_CANARY: "canary-value-4711",
    });
    for (const script of ["default", "ask", "env", "malformed"]) {
      expect(await turn(client, session, script)).toBe("done");
    }
    await client.client.call("agents.list", {});
    const secrets = [
      ...thoughtPieces,
      ...defaultText.map((piece) => piece.trim()),
      closingText,
      commandOutput.trim(),
      searchText,
      fetchText,
      thinkText,
      otherText,
      malformedText,
      askText("allow_once"),
      "pnpm test",
      "Search for TODO",
      "https://example.com/docs",
      addedPath,
      modifiedPath,
      "canary-value-4711",
      "stand-in-secret@example.com",
    ].filter((text) => text !== "");
    for (const text of secrets) {
      expect(server.stderr(), text).not.toContain(text);
      expect(server.stdout(), text).not.toContain(text);
    }
    expect(server.stderr()).toContain(`Starting ${hooks.id}`);
  });

  test("a project that is not trusted fails the open with the text, and no process starts", async () => {
    const server = await begin();
    const client = await connect();
    const project = await addProject(client, "untrusted");
    const session = await startSession(client, hooks.id, project);
    expect(await turn(client, session, "default")).toBe("error");
    const items = await itemsOf(client, session);
    expect(kinds(items)).toEqual(["user", "turn-end"]);
    expect(items[1]).toMatchObject({ outcome: "failed", error: acpTexts.untrusted(name) });
    expect(server.stderr()).not.toContain("Started the agent process");
    expect(server.stderr()).not.toContain(`Starting ${hooks.id}`);
    expect(standInSessions()).toEqual([]);
  });
});

test.each([
  ["ask", true, "allow_once"],
  ["ask allow_always,reject_once", false, "reject_once"],
  ["ask allow_always,reject_always", false, "reject_always"],
] as const)("Copilot sends the person's choice for %s", async (text, allow, answer) => {
  await begin();
  const client = await connect();
  const session = await startSession(client, copilot.id, undefined, "ask");
  const from = client.events.length;
  await client.client.call("sessions.send", { session, text });
  const [request] = await waitForOpenRequests(client, session);
  if (request.details.kind !== "approval") throw new Error("Expected approval");
  const choice = request.details.choices.find((option) => option.allows === allow)!;
  await client.client.call("sessions.answer", {
    session,
    request: request.request,
    answer: { kind: "approval", choice: choice.id },
  });
  await waitForState(client, session, "done", from);
  const items = await itemsOf(client, session);
  expect(kinds(items)).toEqual(["user", "tool:command", "request", "agent"]);
  expect(items[1]).toMatchObject(
    allow ? { status: "done", tool: { exitCode: 0 } } : { status: "declined" },
  );
  expect(items[2]).toMatchObject({
    kind: "request",
    outcome: "answered",
    choice: { allows: allow },
  });
  expect(agentText(items[3])).toBe(askText(answer));
});

describe("the agent's mode", () => {
  test.each([
    ["acp", "session/set_config_option", "session/set_mode"],
    ["acp-modes-only", "session/set_mode", "session/set_config_option"],
  ])(
    "Antigravity returns from auto to default in %s through %s, and not through %s",
    async (setup, used, unused) => {
      const { client, session } = await openSession(antigravity, setup);
      await client.client.call("sessions.setMode", { session, mode: "auto" });
      expect(await turn(client, session, "mode")).toBe("done");
      await client.client.call("sessions.setMode", { session, mode: "full-access" });
      expect(await turn(client, session, "env")).toBe("done");
      expect(lastAgentText(await itemsOf(client, session))).toMatch(/\nmode: default$/u);
      const methods = sentMethods(session);
      expect(methods).toContain(used);
      expect(methods).not.toContain(unused);
    },
  );

  test.each(["acp", "acp-modes-only"])(
    "the test hook set is set to no mode in %s",
    async (setup) => {
      const { client, session } = await openSession(acpTest, setup);
      expect(await turn(client, session, "env")).toBe("done");
      expect(lastAgentText(await itemsOf(client, session))).toMatch(/\nmode: none$/u);
      expect(sentMethods(session)).not.toContain("session/set_mode");
      expect(sentMethods(session)).not.toContain("session/set_config_option");
    },
  );

  test("mode-refused: with Antigravity the turn fails with the stand-in's text, and agents.list stops offering full access until the server restarts", async () => {
    const server = await begin();
    const client = await connect();
    const project = await addProject(client);
    const session = await startSession(client, antigravity.id, project);
    chooseStartScript("mode-refused");
    expect(await turn(client, session, "default")).toBe("error");
    const items = await itemsOf(client, session);
    expect(kinds(items)).toEqual(["user", "turn-end"]);
    expect(items[1]).toMatchObject({ outcome: "failed", error: modeRefusedText });
    const modes = async (id: string) =>
      (await client.client.call("agents.list", {})).agents.find((agent) => agent.id === id)
        ?.permissionModes;
    expect(await modes(antigravity.id)).toEqual([
      { mode: "accept-edits", enforcedBy: "agent" },
      { mode: "auto", enforcedBy: "agent" },
    ]);
    expect(await modes(acpTest.id)).toEqual([{ mode: "full-access", enforcedBy: "app" }]);
    expect(server.stderr()).toContain(
      `Stopped offering the mode full-access of the agent ${antigravity.id}`,
    );
    expect(
      await refusal(
        client.client.call("sessions.start", {
          project,
          agent: antigravity.id,
          mode: "full-access",
        }),
      ),
    ).toMatchObject({ code: "mode_unavailable" });
  });

  test("mode-refused: the test hook set selects no mode, so nothing is refused", async () => {
    const { client, session } = await openSession(acpTest);
    chooseStartScript("mode-refused");
    expect(await turn(client, session, "mode-refused")).toBe("done");
    expect(lastAgentText(await itemsOf(client, session))).toBe(modeRefusedPromptText);
    const { agents } = await client.client.call("agents.list", {});
    expect(agents.find((agent) => agent.id === acpTest.id)?.permissionModes).toEqual([
      { mode: "full-access", enforcedBy: "app" },
    ]);
  });

  test("ask: the test hook set answers with allow_once in full access without declared modes", async () => {
    const { server, client, session } = await openSession(acpTest);
    expect(await turn(client, session, "ask")).toBe("done");
    const items = await itemsOf(client, session);
    expect(kinds(items)).toEqual(["user", "tool:command", "agent"]);
    expect(items[1]).toMatchObject({ status: "done", tool: { exitCode: 0 } });
    expect(agentText(items[2])).toBe(askText("allow_once"));
    expect(server.stderr()).not.toContain("asked for a permission");
  });
});

/**
 * Measured: a server that streams the text on stays alive down to a heap limit of 56 MiB and dies
 * at 40 MiB, and at 56 to 80 MiB its resident memory grew by 35 to 64 MiB. A server that keeps
 * every line it reads runs out of heap at 80 MiB.
 */
const floodHeapLimitMiB = 80;
const floodMemoryBound = 160 * 1024 * 1024;

describe("flood with Antigravity", () => {
  const hooks = antigravity;
  test("memory stays bounded, another connection is served, the text goes on with nothing lost, the output keeps its end, and the 2 MiB diff has no hunks", async () => {
    const server = await begin("acp", {
      NODE_OPTIONS: `--max-old-space-size=${floodHeapLimitMiB}`,
    });
    const pid = server.child.pid as number;
    const client = await connect();
    const other = await connect();
    const session = await startSession(client, hooks.id);
    const before = residentBytes(pid);
    let peak = before;
    let slowestPing = 0;
    const from = client.events.length;
    await client.client.call("sessions.send", { session, text: "flood" });
    while (states(client, session, from).at(-1) !== "done") {
      const sent = Date.now();
      await withTimeout(other.client.call("ping", {}), 5000, "a ping during the flood");
      slowestPing = Math.max(slowestPing, Date.now() - sent);
      peak = Math.max(peak, residentBytes(pid));
      await sleep(50);
    }
    expect(peak - before).toBeLessThan(floodMemoryBound);
    expect(slowestPing).toBeLessThan(2000);
    const items = await itemsOf(client, session);
    checkOrder(items);
    expect(kinds(items).slice(-2)).toEqual(["tool:command", "tool:edit"]);
    let length = 0;
    for (const item of items) {
      if (item.kind === "agent") {
        expect(item.streaming).toBe(false);
        length += item.text.length;
      }
    }
    expect(items.filter((item) => item.kind === "agent").length).toBeGreaterThan(1);
    expect(length).toBe(floodBytes);
    const [command, edit] = items.slice(-2);
    if (command?.kind !== "tool" || command.tool.kind !== "command") throw new Error("no command");
    expect(command.status).toBe("done");
    expect(command.tool.outputTruncated).toBe(true);
    expect(floodOutput().endsWith(command.tool.output ?? "")).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(command))).toBeLessThanOrEqual(maxItemBytes);
    if (edit?.kind !== "tool" || edit.tool.kind !== "edit") throw new Error("no edit");
    expect(edit.status).toBe("done");
    expect(edit.tool.changes).toHaveLength(1);
    expect(edit.tool.changes[0]).toMatchObject({
      path: "src/big.ts",
      change: "modified",
      hunks: [],
    });
  });
});
