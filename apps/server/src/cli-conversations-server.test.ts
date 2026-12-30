import { spawn } from "node:child_process";
import { once } from "node:events";
import { getSessionMessages } from "@anthropic-ai/claude-agent-sdk";
import { plainText } from "./clean-text.ts";
import { transcript } from "./cli-conversations.ts";
import { lines } from "./cli-files.ts";
import { desktopPng } from "./devices/desktop-png.ts";
import { randomBytes, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import {
  appendFileSync,
  chmodSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  existsSync,
  mkdirSync,
  writeFileSync,
  renameSync,
  utimesSync,
} from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import {
  allowUsage,
  addProject,
  dataDir,
  entityData,
  connect,
  folder,
  home,
  known,
  refusal,
  start,
  stop,
  timeline,
  turn,
  useSessionServers,
} from "./test-session-server.ts";

vi.setConfig({ testTimeout: 60000 });
useSessionServers();

const blue = desktopPng({ width: 1, height: 1, pixels: Uint8Array.of(0, 0, 255, 255) }).toString(
  "base64",
);

test("a cutoff inside Pi setup leaves the first picture and reply without an omission notice", async () => {
  const path = join(home, "setup.jsonl");
  const prompt = {
    type: "message",
    message: { role: "user", content: [{ type: "image", data: blue }] },
  };
  const reply = { type: "message", message: { role: "assistant", content: "Blue" } };
  const history = [prompt, reply].map((row) => JSON.stringify(row)).join("\n");
  writeFileSync(
    path,
    [
      JSON.stringify({ type: "session", cwd: folder }),
      JSON.stringify({ type: "model_change", modelId: "vision" }),
      history,
    ].join("\n"),
  );
  expect(await lines(path, Buffer.byteLength(history) + 10, "pi")).toMatchObject({
    cut: false,
    records: [prompt, reply],
  });
});

function expectNoInheritedChoice(session: string) {
  const db = new DatabaseSync(join(dataDir, "server.db"), { readOnly: true });
  try {
    expect(
      db.prepare("SELECT 1 FROM cli_model_choices WHERE session_id = ?").get(session),
    ).toBeUndefined();
  } finally {
    db.close();
  }
}

test("continue a terminal transcript once, keeping its messages and resume id", async () => {
  const dir = join(home, "custom/projects", folder.replace(/[^a-zA-Z0-9]/gu, "-"));
  mkdirSync(dir, { recursive: true });
  const sessionId = randomUUID();
  mkdirSync(join(home, ".claude-stand-in"));
  writeFileSync(join(home, ".claude-stand-in", sessionId), "[]");
  const user = randomUUID();
  const step = randomUUID();
  const output = randomUUID();
  const line = (type: string, content: unknown, uuid: string, parentUuid: string | null) =>
    JSON.stringify({
      sessionId,
      cwd: folder,
      type,
      uuid,
      parentUuid,
      isSidechain: false,
      timestamp: new Date(uuid === user ? 1000 : uuid === step ? 2000 : 3000).toISOString(),
      entrypoint: "cli",
      message: { role: type, content, model: "stand-in-large-1", effort: "low" },
    });
  const path = join(dir, sessionId + ".jsonl");
  writeFileSync(
    path,
    line("user", "Find the tide", user, null) +
      "\n" +
      line(
        "assistant",
        [
          { type: "tool_use", name: "Bash", input: { command: "pwd" }, id: "call" },
          { type: "tool_use", name: "Agent", input: { description: "Check" }, id: "child" },
        ],
        step,
        user,
      ) +
      "\n" +
      line(
        "user",
        [
          { type: "tool_result", tool_use_id: "call", content: "dock" },
          { type: "tool_result", tool_use_id: "child", content: "report" },
        ],
        output,
        step,
      ) +
      "\n" +
      line("assistant", "High at noon", randomUUID(), output) +
      "\n",
  );
  writeFileSync(join(dir, randomUUID() + ".jsonl"), "broken\n");
  const usage = (id: string, input: number) =>
    JSON.stringify({
      type: "assistant",
      sessionId,
      cwd: folder,
      timestamp: new Date().toISOString(),
      message: { id, model: "m", usage: { input_tokens: input, output_tokens: input } },
    }) + "\n";
  appendFileSync(path, usage("terminal", 7));
  await start();
  const client = await connect();
  await allowUsage(client, "claudecode");
  await client.client.call("settings.update", {
    agentPreferences: {
      claudecode: {
        added: [{ id: "stand-in-large-1" }],
        env: [{ name: "CLAUDE_CONFIG_DIR", value: join(home, "custom") }],
      },
    },
  });
  const list = () => client.client.call("sessions.cli", {});
  const { conversations } = await list();
  expect(conversations).toMatchObject([{ agent: "claudecode", folder, title: "Find the tide" }]);
  expect(JSON.stringify(conversations)).not.toContain(dir);
  await client.client.call("settings.update", {
    agentDetails: { claudecode: { name: "Reef" } },
    changed: { agentDetails: ["claudecode"] },
  });
  const again = (await list()).conversations[0]!;
  expect([conversations[0]!.name, again.name]).toEqual(["Claude Code", "Reef"]);
  expect(again.key).toBeTruthy();
  expect(again.key).toBe(conversations[0]!.key);
  expect(again.id).not.toBe(conversations[0]!.id);
  const params = { id: conversations[0]!.id, confirmed: true };
  renameSync(folder, folder + "-gone");
  expect((await list()).missing).toBe(true);
  expect((await list()).conversations).toEqual([]);
  expect((await refusal(client.client.call("sessions.continueCli", params))).message).toContain(
    "folder",
  );
  renameSync(folder + "-gone", folder);
  const take = () => client.client.call("sessions.continueCli", params);
  const [first, second] = await Promise.all([take(), take()]);
  expect(first).toEqual(second);
  expect((await list()).conversations).toEqual([]);
  const { session } = first;
  expectNoInheritedChoice(session);
  expect(known(await timeline(client, session))).toMatchObject([
    { kind: "user", text: "Find the tide", time: 1000 },
    {
      kind: "tool",
      time: 2000,
      status: "done",
      tool: { kind: "command", command: "pwd", output: "dock" },
    },
    { kind: "tool", status: "done", tool: { name: "Agent", output: "report" } },
    { kind: "agent", text: "High at noon", time: 3000 },
  ]);
  expect(await entityData(client, "session", session)).toMatchObject({
    model: "stand-in-large",
    thinkingLevel: "low",
  });
  const { project } = await entityData(client, "session", session);
  await client.client.call("projects.setTrust", { project, trust: "trusted" });
  expect(await turn(client, session, "recall")).toBe("done");
  expect(known(await timeline(client, session)).at(-1)).toMatchObject({
    text: "Asked to resume " + sessionId,
  });
  expect(await turn(client, session, "usage-10")).toBe("done");
  appendFileSync(path, usage("continued", 10));
  const report = (scope: "all" | "whaleshark") =>
    client.client.call("usage.report", {
      scope,
      by: "model",
      project,
      since: Date.now() - 60000,
      until: Date.now() + 60000,
    });
  expect((await report("all")).totals.input).toBe(17);
  expect((await report("whaleshark")).totals.input).toBe(10);
});

test.each(["Chart a route", ""])(
  "only terminal threads from Codex are offered and resume in the existing folder with preview %j",
  async (preview) => {
    const title = preview || "Codex conversation";
    const id = randomUUID();
    const dir = join(home, ".codex-stand-in");
    mkdirSync(join(dir, "threads"), { recursive: true });
    const path = join(home, ".codex/sessions", "rollout-" + id + ".jsonl");
    mkdirSync(join(home, ".codex"), { recursive: true });
    mkdirSync(join(home, "rollouts"));
    symlinkSync(join(home, "rollouts"), join(home, ".codex/sessions"));
    writeFileSync(
      path,
      JSON.stringify({ type: "turn_context", payload: { model: "large", effort: "high" } }) +
        "\n" +
        JSON.stringify({ type: "response_item", output: "x".repeat(2300000) }),
    );
    writeFileSync(join(dir, "threads", id), '{"turns":1}');
    writeFileSync(
      join(dir, "cli"),
      JSON.stringify({
        id,
        cwd: folder,
        source: "cli",
        status: { type: preview ? "idle" : "notLoaded" },
        name: '::browser-complete{title="Checked the route"}',
        preview: preview || '::note{id="a"}',
        model: "large",
        reasoningEffort: preview ? null : "low",
        oversized: !preview,
        updatedAt: 1700000000,
        path: preview ? path : "private storage",
        turns: [
          {
            id: "t1",
            items: [
              {
                type: "userMessage",
                id: "u",
                content: preview
                  ? [
                      { type: "text", text: preview },
                      { type: "image", url: "data:image/png;base64,AA==" },
                      { type: "text", text: "Middle" },
                      { type: "image", url: "data:image/png;base64," + blue },
                      { type: "text", text: "Tomorrow" },
                    ]
                  : Array.from({ length: 12 }, (_, i) => ({
                      type: "localImage",
                      path: i + ".png",
                    })),
              },
              {
                type: "collabAgentToolCall",
                id: "spawn",
                tool: "spawnAgent",
                status: "completed",
                senderThreadId: id,
                receiverThreadIds: ["child"],
                prompt: "Check",
                agentsStates: { child: { status: "completed", message: "report" } },
              },
              {
                type: "subAgentActivity",
                id: "activity",
                agentThreadId: "second",
                kind: "started",
                agentPath: "/root/chart",
                startedAtMs: 1699999899123,
              },
              {
                type: "agentMessage",
                id: "step",
                phase: "commentary",
                text: '::browser-complete{title="Checked the route"}',
                startedAtMs: 1699999899500,
              },
              { type: "agentMessage", id: "internal", text: '::note{id="a"}' },
              {
                type: "userMessage",
                id: "correction",
                content: [{ type: "text", text: "Avoid the shoal" }],
              },
              { type: "agentMessage", id: "a", text: "Sail east", createdAt: 1699999900 },
            ],
          },
        ],
      }),
    );
    await start("codex");
    const client = await connect();
    const project = await addProject(client);
    if (!preview)
      await client.client.call("settings.update", {
        agentPreferences: {
          codex: { env: [{ name: "CODEX_HOME", value: join(home, "signed-out") }] },
        },
      });
    await client.client.call("projects.setChoices", { project, startMode: "ask" });
    await client.client.call("projects.setVariables", {
      project,
      env: [
        preview ? { name: "UNRELATED_SETTING", value: "yes" } : { name: "CODEX_HOME", value: dir },
      ],
    });
    const listing = await client.client.call("sessions.cli", {});
    if (!preview)
      expect(listing).toMatchObject({ problems: [{ name: "Codex", reason: "signed-out" }] });
    const { conversations } = listing;
    expect(conversations).toMatchObject([{ folder, title, agent: "codex", active: !!preview }]);
    expect(JSON.stringify(conversations)).not.toContain("private storage");
    const { session } = await client.client.call("sessions.continueCli", {
      id: conversations[0]!.id,
      confirmed: true,
    });
    expect(await entityData(client, "session", session)).toMatchObject({
      project,
      mode: "ask",
      model: "large",
      thinkingLevel: preview ? "high" : "low",
    });
    expect(known(await timeline(client, session))).toMatchObject([
      ...(!preview ? [{ kind: "agent", text: "First reply" }] : []),
      {
        kind: "user",
        text: preview
          ? preview + "\nImage\nMiddle\nTomorrow"
          : Array<string>(12).fill("Image").join("\n"),
        ...(preview && { attachments: [{ kind: "image" }] }),
        time: 0,
      },
      { kind: "tool", status: "done", tool: { name: "spawnAgent", output: "report" } },
      { kind: "subagent", time: 1699999899123 },
      {
        kind: "tool",
        status: "done",
        tool: { kind: "other", name: "Browser", summary: "Checked the route" },
        time: 1699999899500,
      },
      { kind: "user", text: "Avoid the shoal", continuesTurn: true },
      { kind: "agent", text: "Sail east", time: 1699999900000 },
    ]);
    if (preview) {
      const held = join(dir, "held");
      writeFileSync(held, "");
      expect(await turn(client, session, "env")).toBe("error");
      expect((await timeline(client, session)).at(-1)).toMatchObject({
        kind: "turn-end",
        why: "Another program has this conversation open. Close it there and try again.",
      });
      rmSync(held);
    }
    expectNoInheritedChoice(session);
    expect(await turn(client, session, "env")).toBe("done");
    expect((await entityData(client, "session", session)).title).toBe(title);
    expect(known(await timeline(client, session)).at(-1)).toMatchObject({
      text: expect.stringContaining("request: thread/resume"),
    });
    expect(await turn(client, session, "models")).toBe("done");
    expect(known(await timeline(client, session)).at(-1)).toMatchObject({
      text: expect.stringContaining(preview ? "large high" : "large low"),
    });
  },
);

test("Pi skips damaged records and keeps the newest messages with a cut line", async () => {
  const dir = join(home, ".pi/agent/sessions/demo");
  mkdirSync(dir, { recursive: true });
  const id = randomUUID();
  const log = join(dir, id + ".jsonl");
  const lines = [JSON.stringify({ type: "session", id, cwd: folder }), "partial"];
  for (let i = 0; i < 160; i++) {
    lines.push(
      JSON.stringify({ type: "message", message: { role: "user", content: "Tide " + i } }),
      JSON.stringify({
        type: "message",
        message: { role: "assistant", content: [{ type: "text", text: "Reply " + i }] },
      }),
    );
  }
  lines.push(
    JSON.stringify({ type: "model_change", provider: "example", modelId: "vision" }),
    JSON.stringify({ type: "thinking_level_change", thinkingLevel: "low" }),
  );
  writeFileSync(log, lines.join("\n"));
  writeFileSync(
    join(dir, "invalid.jsonl"),
    [JSON.stringify({ type: "session", id: "-bad", cwd: folder }), lines[2]].join("\n"),
  );
  for (const size of [9000, 2200000]) {
    writeFileSync(
      join(dir, size + ".jsonl"),
      JSON.stringify({ type: "session", id: "broken" + size, cwd: folder }) +
        "\n" +
        "x".repeat(size),
    );
  }
  const older = join(dir, "older.jsonl");
  const png = picture(4);
  const image = { type: "image", data: png.toString("base64") };
  writeFileSync(
    older,
    [
      JSON.stringify({ type: "session", id: "older", cwd: folder }),
      JSON.stringify({ type: "model_change", provider: "example", modelId: "vision" }),
      JSON.stringify({ type: "thinking_level_change", thinkingLevel: "medium" }),
      JSON.stringify({
        type: "message",
        message: { role: "user", content: [image, image] },
      }),
      lines[3],
      JSON.stringify({ type: "model_change", provider: "example", modelId: "retired" }),
    ].join("\n"),
  );
  utimesSync(older, 100, 100);
  mkdirSync(join(home, "pi-sessions"));
  writeFileSync(
    join(home, "pi-sessions", id),
    JSON.stringify({
      history: 1,
      usage: 0,
      model: {
        provider: "example",
        id: "vision",
        name: "Vision",
        reasoning: true,
        input: ["text", "image"],
      },
      thinkingLevel: "medium",
    }),
  );
  writeFileSync(
    join(home, "pi-sessions", "older"),
    JSON.stringify({
      history: 1,
      usage: 0,
      model: { provider: "example", id: "plain", input: ["text"] },
      thinkingLevel: "off",
    }),
  );
  await start("pi");
  const client = await connect();
  const project = await addProject(client);
  const { conversations } = await client.client.call("sessions.cli", {});
  const terminal = spawn(
    process.execPath,
    ["-e", "process.stdin.resume()", "--", "--session", older],
    {
      argv0: "pi",
      cwd: folder,
    },
  );
  const closed = once(terminal, "close");
  try {
    expect((await client.client.call("sessions.cli", {})).conversations).toMatchObject([
      { active: false },
      { active: true },
    ]);
    expect(
      (await refusal(client.client.call("sessions.continueCli", { id: conversations[1]!.id })))
        .code,
    ).toBe("conflict");
  } finally {
    terminal.stdin.end();
    await closed;
  }
  expect(conversations).toMatchObject([
    { title: "Tide 0", agent: "pi", active: false },
    { title: "Pi conversation", updated: 100000, active: false },
  ]);
  const params = { id: conversations[0]!.id, confirmed: true };
  const recent = { id: conversations[1]!.id };
  utimesSync(older, new Date(), new Date());
  await client.client.call("projects.setChoices", { project, startMode: "ask" });
  expect(
    (await refusal(client.client.call("sessions.continueCli", { ...recent, confirmed: true })))
      .code,
  ).toBe("mode_unavailable");
  await client.client.call("projects.setChoices", { project, startMode: null });
  const imported = await client.client.call("sessions.continueCli", recent);
  expect(known(await timeline(client, imported.session))).toMatchObject([
    {
      kind: "user",
      text: "",
      attachments: [
        { kind: "image", size: png.length },
        { kind: "image", size: png.length },
      ],
    },
    { kind: "agent", text: "Reply 0" },
    { kind: "notice", text: expect.stringContaining("default") },
  ]);
  expect(await turn(client, imported.session, "models")).toBe("done");
  expect(known(await timeline(client, imported.session)).at(-1)).toMatchObject({
    text: expect.stringContaining("example/vision medium"),
  });
  writeFileSync(log, "broken");
  await refusal(client.client.call("sessions.continueCli", params));
  writeFileSync(log, lines.join("\n"));
  const listings = () => readFileSync(join(home, "pi-listings"), "utf8").trim().split("\n").length;
  const before = listings();
  const { session } = await client.client.call("sessions.continueCli", params);
  expect(await entityData(client, "session", session)).toMatchObject({
    model: "example/vision",
    thinkingLevel: "low",
  });
  expect(listings() - before).toBe(1);
  const items = known(await timeline(client, session));
  expect(await turn(client, session, "models")).toBe("done");
  expect(known(await timeline(client, session)).at(-1)).toMatchObject({
    text: expect.stringContaining("example/vision low"),
  });
  expect(items.at(-1)).toMatchObject({ kind: "agent", text: "Reply 159" });
  expect(items[0]).toMatchObject({ kind: "notice", text: "Earlier messages were left out." });
});

test.each(["copilot-usage", "acp"])("a retired model leaves the choice to %s", async (setup) => {
  const dir = join(home, ".acp-stand-in");
  mkdirSync(dir);
  const sessionId = setup === "acp" ? randomUUID() : "stand-in-session-1";
  writeFileSync(join(dir, sessionId), "1");
  writeFileSync(join(dir, "retired-model"), "");
  writeFileSync(
    join(home, "listed-session"),
    JSON.stringify({ sessionId, cwd: folder, title: "Tide" }),
  );
  await start(setup);
  const client = await connect();
  await addProject(client);
  const { conversations } = await client.client.call("sessions.cli", {});
  const { session } = await client.client.call("sessions.continueCli", {
    id: conversations[0]!.id,
    confirmed: true,
  });
  expect(known(await timeline(client, session)).at(-1)).toMatchObject({
    kind: "notice",
    text: expect.stringContaining("default"),
  });
  expect(readdirSync(dir).sort()).toEqual(["retired-model", sessionId].sort());
  expect(await turn(client, session, "models")).toBe("done");
  expect(known(await timeline(client, session)).at(-1)).toMatchObject({
    text: setup === "acp" ? "gone high" : "gone low",
  });
});

test.each(["opencode", "copilot-usage", "retired", "project", "lost-level", "models-fail"])(
  "loads earlier turns through %s",
  async (setup) => {
    const acp = setup === "copilot-usage";
    const retired = setup === "retired";
    const fallback = retired || setup === "models-fail";
    const lost = setup === "lost-level";
    const local = setup === "project" || lost;
    if (local) writeFileSync(join(folder, "opencode.json"), "{}");
    const model = {
      providerID: "test",
      id: retired ? "gone" : local ? "local" : "example",
      variant: lost ? "gone" : "low",
    };
    const dir = join(home, acp ? ".acp-stand-in" : ".opencode-stand-in");
    mkdirSync(dir);
    const id = acp ? "stand-in-session-1" : "ses_old";
    const title = "Earlier message 1";
    const alias = join(home, "alias");
    symlinkSync(folder, alias);
    writeFileSync(
      join(dir, id),
      acp
        ? "1"
        : JSON.stringify({
            id,
            title,
            location: { directory: alias },
            time: { updated: 1 },
            permissions: [],
            agent: "build",
            model,
          }),
    );
    if (acp)
      writeFileSync(
        join(home, "listed-session"),
        JSON.stringify({ sessionId: id, cwd: folder, title, updatedAt: new Date().toISOString() }),
      );
    const server = await start(retired || local ? "opencode" : setup);
    let client = await connect();
    if (retired)
      await client.client.call("settings.update", {
        agentPreferences: { opencode: { added: [{ id: "test/gone" }] } },
      });
    await addProject(client);
    const { conversations } = await client.client.call("sessions.cli", {});
    expect(conversations).toMatchObject([{ folder, title }]);
    const { session } = await client.client.call("sessions.continueCli", {
      id: conversations[0]!.id,
      confirmed: true,
    });
    expect(known(await timeline(client, session))).toMatchObject([
      acp
        ? { kind: "compaction", status: "done", tokensBefore: 87 }
        : { kind: "user", text: "First message", time: 0 },
      {
        kind: "user",
        text: acp
          ? title + "x".repeat(40000) + "\n" + Array<string>(12).fill("Image").join("\n") + "\nend"
          : title,
      },
      acp
        ? { kind: "tool", status: "done", tool: { kind: "edit" } }
        : { kind: "compaction", status: "done" },
      { kind: "agent", text: "Earlier reply 1", time: acp ? 0 : 1 },
      ...(fallback ? [{ kind: "notice", text: expect.stringContaining("default") }] : []),
    ]);
    expect(await entityData(client, "session", session)).toMatchObject({
      model: fallback ? null : acp ? "one" : "test/" + model.id,
      thinkingLevel: fallback ? null : model.variant,
    });
    if (fallback) {
      await stop(server);
      await start("opencode");
      client = await connect();
    }
    expect(await turn(client, session, acp ? "history" : "env")).toBe("done");
    if (!acp) {
      const saved = () => JSON.parse(readFileSync(join(dir, id), "utf8")) as unknown;
      expect(saved()).toMatchObject({ model });
      const log = readFileSync(join(dataDir, "logs", "agents.log"), "utf8");
      expect(log).not.toContain("/session/ses_old/model");
      const prompt = log.split("\n").find((line) => line.includes("/session/ses_old/prompt "));
      if (lost) {
        expect(prompt).toContain('"id":"local"');
        expect(prompt).toContain('"variant":"default"');
        await stop(server);
        await start("opencode");
        client = await connect();
        expect(await turn(client, session, "env")).toBe("done");
        expect(
          known(await timeline(client, session)).filter((item) => item.kind === "notice"),
        ).toHaveLength(1);
        expect(await entityData(client, "session", session)).toMatchObject({
          model: "test/local",
          thinkingLevel: null,
        });
        const reopened = readFileSync(join(dataDir, "logs", "agents.log"), "utf8");
        expect(
          reopened.split("\n").findLast((line) => line.includes("/session/ses_old/prompt ")),
        ).toContain('"id":"local"');
      } else {
        if (local) expect(prompt).toContain('"id":"local"');
        expect(prompt).toContain(fallback ? '"variant":"default"' : '"variant":"low"');
      }
      await client.client.call("sessions.setModel", {
        session,
        model: "test/plain",
        thinkingLevel: null,
      });
      expect(saved()).toMatchObject({ model: { providerID: "test", id: "plain" } });
    }
    expect(
      known(await timeline(client, session)).filter(
        (i) => i.kind === "user" && i.text.startsWith(title),
      ),
    ).toHaveLength(1);
  },
);

function picture(mib: number) {
  const width = 1024;
  const height = Math.ceil((mib * 1024) / 3);
  return desktopPng({ width, height, pixels: randomBytes(width * height * 4) });
}

test.each([false, true])(
  "a Claude picture conversation reports whether the first message was left out: %s",
  async (cut) => {
    const earlier = cut ? randomUUID() : null;
    const dir = join(home, ".claude/projects", folder.replace(/[^a-zA-Z0-9]/gu, "-"));
    mkdirSync(dir, { recursive: true });
    const sessionId = randomUUID();
    const user = randomUUID();
    const common = {
      sessionId,
      cwd: folder,
      entrypoint: "cli",
      timestamp: new Date().toISOString(),
    };
    const png = picture(2);
    const image = {
      type: "image",
      source: { type: "base64", media_type: "image/png", data: png.toString("base64") },
    };
    writeFileSync(
      join(dir, sessionId + ".jsonl"),
      [
        { ...common, type: "file-history-snapshot", snapshot: {} },
        ...(earlier
          ? [
              {
                ...common,
                type: "user",
                uuid: earlier,
                parentUuid: null,
                message: { role: "user", content: "First" },
              },
            ]
          : []),
        {
          ...common,
          type: "user",
          uuid: user,
          parentUuid: earlier,
          message: { role: "user", content: [image] },
        },
        {
          ...common,
          type: "assistant",
          uuid: randomUUID(),
          parentUuid: user,
          message: { role: "assistant", content: "Blue" },
        },
      ]
        .map((row) => JSON.stringify(row))
        .join("\n"),
    );
    await start();
    const client = await connect();
    const { conversations } = await client.client.call("sessions.cli", {});
    const { session } = await client.client.call("sessions.continueCli", {
      id: conversations[0]!.id,
      confirmed: true,
    });
    expect(known(await timeline(client, session))).toMatchObject([
      ...(cut ? [{ kind: "notice" }] : []),
      { kind: "user", attachments: [{ kind: "image", size: png.length }] },
      { kind: "agent", text: "Blue" },
    ]);
  },
);

test("reads the tail of a large Claude transcript and excludes SDK starts", async () => {
  const cwd = join(folder, "a".repeat(201));
  mkdirSync(cwd);
  let key = "";
  await getSessionMessages(randomUUID(), {
    dir: cwd,
    sessionStore: {
      append: async () => {},
      load: async ({ projectKey }) => {
        key = projectKey;
        return [];
      },
    },
  });
  const dir = join(home, ".claude/projects", key);
  mkdirSync(dir, { recursive: true });
  for (const entrypoint of ["cli", "sdk-ts"]) {
    const sessionId = randomUUID();
    const path = join(dir, sessionId + ".jsonl");
    const ids = Array.from({ length: 8 }, () => randomUUID());
    const line = (role: string, content: string, index: number, parent = index - 1) =>
      JSON.stringify({
        type: role,
        sessionId,
        cwd,
        entrypoint,
        uuid: ids[index],
        parentUuid: ids[parent] ?? null,
        isMeta: index === 5,
        ...(role === "system" && {
          subtype: "compact_boundary",
          compactMetadata: { trigger: "auto", preTokens: 120, postTokens: 40 },
        }),
        timestamp: new Date(Date.now() + index).toISOString(),
        message: { role, content },
      });
    writeFileSync(
      path,
      [
        line("user", "First message", 0),
        line("assistant", "x".repeat(2200000), 1),
        line("system", "Conversation compacted", 7, 1),
        line("user", "Last question", 2, 7),
        line("assistant", "Abandoned", 3),
        line("user", "Discarded", 4),
        line("user", "Internal", 5, 2),
        line("assistant", "Last answer", 6),
      ].join("\n"),
    );
  }
  await start();
  const client = await connect();
  const { conversations } = await client.client.call("sessions.cli", {});
  expect(conversations).toHaveLength(1);
  const { session } = await client.client.call("sessions.continueCli", {
    id: conversations[0]!.id,
    confirmed: true,
  });
  expect(known(await timeline(client, session))).toMatchObject([
    { kind: "notice" },
    { kind: "compaction", status: "done", tokensBefore: 120, tokensAfter: 40 },
    { kind: "user", text: "Last question" },
    { kind: "agent", text: "Last answer" },
  ]);
});

test("Pi follows the selected branch beyond the transcript tail", async () => {
  const dir = join(home, ".pi/agent/sessions/demo");
  mkdirSync(dir, { recursive: true });
  const id = randomUUID();
  writeFileSync(
    join(dir, id + ".jsonl"),
    [
      { type: "session", id, cwd: folder },
      { type: "thinking_level_change", id: "a", parentId: null, thinkingLevel: "low" },
      { type: "thinking_level_change", id: "b", parentId: "a", thinkingLevel: "high" },
      {
        type: "message",
        id: "c",
        parentId: "a",
        message: { role: "user", content: "x".repeat(2200000) },
      },
      { type: "message", id: "d", parentId: "c", message: { role: "user", content: "Next" } },
      {
        type: "message",
        id: "e",
        parentId: "d",
        message: {
          role: "assistant",
          provider: "example",
          model: "vision",
          content: [{ type: "text", text: "Done" }],
        },
      },
    ]
      .map((row) => JSON.stringify(row))
      .join("\n"),
  );
  await start("pi");
  const client = await connect();
  const { conversations } = await client.client.call("sessions.cli", {});
  const { session } = await client.client.call("sessions.continueCli", {
    id: conversations[0]!.id,
    confirmed: true,
  });
  expect(await entityData(client, "session", session)).toMatchObject({
    model: "example/vision",
    thinkingLevel: "low",
  });
});

test.each([true, false])(
  "Pi imports only the current branch with a long first message: %s",
  async (long) => {
    const dir = join(home, ".pi/agent/sessions/demo");
    mkdirSync(dir, { recursive: true });
    const id = randomUUID();
    const first = long ? "x".repeat(9000) : "First";
    const message = (id: string, parentId: string | null, content: string) => ({
      type: "message",
      id,
      parentId,
      message: { role: "user", content },
    });
    writeFileSync(
      join(dir, id + ".jsonl"),
      [
        { type: "session", id, cwd: folder },
        {
          type: "message",
          id: "image",
          parentId: null,
          message: {
            role: "user",
            timestamp: 1234,
            content: [{ type: "image", data: blue }],
          },
        },
        message("old", "image", "Discarded title"),
        message("a", "image", first),
        message("b", "a", "Abandoned".repeat(1200)),
        {
          type: "compaction",
          id: "compact",
          parentId: "a",
          tokensBefore: 90,
          estimatedTokensAfter: 30,
        },
        { type: "thinking_level_change", id: "level", parentId: "compact", thinkingLevel: "high" },
        message("c", "level", "Current"),
        {
          type: "message",
          id: "d",
          parentId: "c",
          message: {
            role: "assistant",
            provider: "example",
            model: "plain",
            content: [
              { type: "toolCall", name: "bash", id: "call", arguments: { command: "pwd" } },
              { type: "text", text: "Done" },
            ],
          },
        },
      ]
        .map((row) => JSON.stringify(row))
        .join("\n"),
    );
    await start("pi");
    const client = await connect();
    const { conversations } = await client.client.call("sessions.cli", {});
    const title = long ? "Pi conversation" : first;
    expect(conversations).toMatchObject([{ title }]);
    const { session } = await client.client.call("sessions.continueCli", {
      id: conversations[0]!.id,
      confirmed: true,
    });
    expect(await entityData(client, "session", session)).toMatchObject({
      title,
      model: "example/plain",
      thinkingLevel: null,
    });
    const items = known(await timeline(client, session));
    expect(items).toMatchObject([
      {
        kind: "user",
        text: "",
        time: 1234,
        attachments: [{ kind: "image", mediaType: "image/png" }],
      },
      { kind: "user", text: first, time: 0 },
      { kind: "compaction", status: "done", tokensBefore: 90, tokensAfter: 30 },
      { kind: "user", text: "Current" },
      { kind: "tool" },
      { kind: "agent", text: "Done" },
    ]);
    const prompt = items[0]!;
    if (prompt.kind !== "user") throw new Error();
    expect(
      await client.client.call("images.read", {
        source: { kind: "sent", session, item: prompt.id, attachment: prompt.attachments![0]!.id },
      }),
    ).toMatchObject({ data: blue });
  },
);

test.each([true, false])(
  "ACP checks trust before loading, with optional metadata: %s",
  async (metadata) => {
    const dir = join(home, ".acp-stand-in");
    mkdirSync(dir);
    const sessionId = "stand-in-session-1";
    writeFileSync(join(dir, sessionId), "1");
    writeFileSync(
      join(home, "listed-session"),
      JSON.stringify({
        sessionId,
        cwd: folder,
        ...(metadata && { title: "First", updatedAt: new Date(1000).toISOString() }),
      }),
    );
    await start("copilot-usage");
    const client = await connect();
    if (!metadata) writeFileSync(join(folder, "AGENTS.md"), "Instructions");
    const project = metadata ? await addProject(client, "untrusted") : undefined;
    const { conversations } = await client.client.call("sessions.cli", {});
    expect(conversations).toMatchObject([
      { updated: metadata ? 1000 : 0, title: expect.any(String) },
    ]);
    const take = () => client.client.call("sessions.continueCli", { id: conversations[0]!.id });
    expect((await refusal(take())).code).toBe(metadata ? "not_allowed" : "trust_required");
    const existing = project ?? (await addProject(client, "ask"));
    if (!project) expect((await refusal(take())).code).toBe("trust_required");
    expect(existsSync(join(home, "loaded-session"))).toBe(false);
    await client.client.call("projects.setTrust", {
      project: existing,
      trust: "trusted",
    });
    await take();
    expect(existsSync(join(home, "loaded-session"))).toBe(true);
  },
);

test("only eligible folders are offered and a later worktree refusal is preserved", async () => {
  const dir = join(home, ".pi/agent/sessions/demo");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "a.jsonl"),
    JSON.stringify({ type: "session", id: "abc", cwd: folder }) +
      '\n{"message":{"role":"user","content":"Chart"}}',
  );
  await start("pi");
  const { client } = await connect();
  const { conversations } = await client.call("sessions.cli", {});
  await client.call("settings.update", { worktreeFolder: folder });
  expect(await client.call("sessions.cli", {})).toMatchObject({
    conversations: [],
    missing: false,
  });
  expect(
    await refusal(
      client.call("sessions.continueCli", { id: conversations[0]!.id, confirmed: true }),
    ),
  ).toMatchObject({ code: "not_allowed", message: expect.stringContaining("worktree") });
});

test("the selected conversation comes from the project store with project secrets hidden", async () => {
  const dir = join(home, ".pi/agent/sessions/demo");
  const other = join(home, "custom");
  const write = (root: string, text: string, cwd = folder, id = "abc") => {
    mkdirSync(root, { recursive: true });
    writeFileSync(
      join(root, id + ".jsonl"),
      JSON.stringify({ type: "session", id, cwd }) +
        "\n" +
        JSON.stringify({ message: { role: "user", content: text } }) +
        "\n" +
        JSON.stringify({
          type: "message",
          id: "answer",
          timestamp: new Date(Date.now() - 1000).toISOString(),
          message: { role: "assistant", model: "m", usage: { input: root === other ? 17 : 3 } },
        }),
    );
  };
  write(dir, "Default private-value");
  write(other, "Project private-value");
  write(other, "Other folder", home, "other");
  await start("pi");
  const client = await connect();
  await allowUsage(client, "pi");
  const project = await addProject(client);
  const stale = (await client.client.call("sessions.cli", {})).conversations[0]!;
  await client.client.call("projects.setVariables", {
    project,
    env: [{ name: "PI_CODING_AGENT_SESSION_DIR", value: other }],
  });
  expect(
    (await refusal(client.client.call("sessions.continueCli", { id: stale.id, confirmed: true })))
      .code,
  ).toBe("not_found");
  await client.client.call("projects.setSecret", {
    project,
    name: "WS_TEST_KEY",
    value: "private-value",
  });
  await client.client.call("projects.setSecret", {
    project,
    name: "UNRELATED",
    value: "missing-value",
  });
  rmSync(join(dataDir, "projects", "secrets", project, "env-UNRELATED"));
  const { conversations } = await client.client.call("sessions.cli", {});
  expect(conversations).toMatchObject([{ title: "Project [secret]" }]);
  const report = await client.client.call("usage.report", {
    by: "model",
    project,
    scope: "all",
    since: Date.now() - 60000,
    until: Date.now() + 60000,
  });
  expect(report.totals.input).toBe(17);
  await client.client.call("projects.setSecret", {
    project,
    name: "UNRELATED",
    value: "missing-value",
  });
  const take = () =>
    client.client.call("sessions.continueCli", { id: conversations[0]!.id, confirmed: true });

  const { session } = await take();
  expect(known(await timeline(client, session))).toMatchObject([
    { kind: "user", text: "Project [secret]" },
  ]);
});

test("the agent store stays visible with an unrelated missing secret", async () => {
  const dir = join(home, "custom");
  mkdirSync(dir);
  const now = Date.now();
  writeFileSync(
    join(dir, "a.jsonl"),
    [
      { type: "session", id: "pi-session", cwd: folder },
      { type: "message", message: { role: "user", content: "Chart private-value" } },
      {
        type: "message",
        id: "answer",
        timestamp: new Date(now).toISOString(),
        message: { role: "assistant", model: "m", usage: { input: 17 } },
      },
    ]
      .map((row) => JSON.stringify(row))
      .join("\n"),
  );
  await start("pi");
  const client = await connect();
  await allowUsage(client, "pi");
  const project = await addProject(client);
  await client.client.call("settings.update", {
    agentPreferences: { pi: { env: [{ name: "PI_CODING_AGENT_SESSION_DIR", value: dir }] } },
  });
  for (const name of ["VISIBLE_KEY", "UNRELATED"])
    await client.client.call("agents.setSecret", {
      agent: "pi",
      name,
      value: name === "VISIBLE_KEY" ? "private-value" : "missing-value",
    });
  await client.client.call("agents.list", {});
  rmSync(join(dataDir, "agents", "secrets", "pi", "env-UNRELATED"));
  const { conversations } = await client.client.call("sessions.cli", {});
  const report = await client.client.call("usage.report", {
    by: "model",
    project,
    scope: "all",
    since: now - 60000,
    until: now + 60000,
  });
  expect.soft(report.totals.input).toBe(17);
  expect(conversations).toMatchObject([{ title: "Chart [secret]" }]);
  expect(
    (
      await refusal(
        client.client.call("sessions.continueCli", { id: conversations[0]!.id, confirmed: true }),
      )
    ).code,
  ).toBe("agent_unavailable");
});

test("long replies split without losing text and mark an omitted prefix", () => {
  const sink = transcript(plainText);
  sink.at(1234);
  const text = "🌊".repeat(45000);
  sink.report({
    type: "item-added",
    key: "reply",
    content: { kind: "agent", author: "Test", model: null, streaming: true, text },
  });
  sink.at(4567);
  sink.report({ type: "text-appended", key: "reply", text: "end" });
  const items = sink.items();
  expect(items.map((item) => item.kind)).toEqual(["agent", "agent"]);
  expect(items.map((item) => item.time)).toEqual([1234, 1234]);
  expect(items.map((item) => item.kind === "agent" && item.text).join("")).toBe(text + "end");
  sink.report({ type: "text-appended", key: "reply", text: text.repeat(3) + "last" });
  const tail = sink.items();
  expect(tail[0]?.kind).toBe("notice");
  expect(Buffer.byteLength(JSON.stringify(tail))).toBeLessThanOrEqual(512 * 1024);
  const last = tail.at(-1);
  expect(last?.kind === "agent" && last.text.endsWith("last")).toBe(true);
});

test("split replies and the notice fit within 300 items", () => {
  const sink = transcript(plainText);
  for (let i = 0; i < 299; i++) sink.user(String(i));
  sink.report({
    type: "item-added",
    key: "reply",
    content: {
      kind: "agent",
      author: "Test",
      model: null,
      streaming: false,
      text: "a".repeat(150000),
    },
  });
  const items = sink.items();
  expect(items).toHaveLength(300);
  expect(items[0]?.kind).toBe("notice");
  expect(items[1]).toMatchObject({ kind: "user", text: "2" });
});

test("long prompts keep their ending and mark omitted history", () => {
  const sink = transcript(plainText);
  const prompt = "a".repeat(40000) + " end";
  sink.user(prompt);
  expect(sink.items()).toMatchObject([{ kind: "user", text: prompt }]);
  sink.user("x".repeat(600000) + " final");
  const items = sink.items();
  expect(items[0]?.kind).toBe("notice");
  const last = items.at(-1);
  expect(last?.kind === "user" && last.text.endsWith(" final")).toBe(true);
  expect(Buffer.byteLength(JSON.stringify(items))).toBeLessThanOrEqual(512 * 1024);
});

test("the command line list names tools it could not read", async () => {
  await start("agents-unknown");
  const { client } = await connect();
  expect(await client.call("sessions.cli", {})).toMatchObject({
    problems: expect.arrayContaining([{ name: "Codex", reason: "unreadable" }]),
  });
});

test("a missing Pi store is empty but an unreadable one is reported", async () => {
  await start("pi");
  const { client } = await connect();
  const list = () => client.call("sessions.cli", {});
  expect((await list()).problems ?? []).toEqual([]);
  const dir = join(home, ".pi/agent");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "sessions"), "");
  expect((await list()).problems).toEqual([{ name: "Pi", reason: "unreadable" }]);
});

test.skipIf(!process.getuid?.())(
  "partial Pi reads preserve readable rows and report Pi once",
  async () => {
    const root = join(home, ".pi/agent/sessions");
    const dir = join(root, "project");
    mkdirSync(dir, { recursive: true });
    const file = join(root, "locked.jsonl");
    writeFileSync(file, "");
    writeFileSync(
      join(root, "ok.jsonl"),
      [
        JSON.stringify({ type: "session", id: "ok", cwd: folder }),
        JSON.stringify({ type: "message", message: { role: "user", content: "Tides" } }),
      ].join("\n"),
    );
    await start("pi");
    const { client } = await connect();
    try {
      for (const [directory, transcript] of [
        [0, 0o600],
        [0o700, 0],
        [0, 0],
      ] as const) {
        chmodSync(dir, directory);
        chmodSync(file, transcript);
        expect.soft(await client.call("sessions.cli", {})).toMatchObject({
          conversations: [{ title: "Tides" }],
          problems: [{ name: "Pi", reason: "unreadable" }],
        });
      }
    } finally {
      chmodSync(dir, 0o700);
      chmodSync(file, 0o600);
    }
  },
);
