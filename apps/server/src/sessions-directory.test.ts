import type { DatabaseSync } from "node:sqlite";
import {
  encodeMessage,
  maxFrameLength,
  maxMcpServers,
  maxMcpSwitches,
  maxMcpServerBytes,
  mcpDirectorySchema,
  maxHoldReasonLength,
  maxItemBytes,
  permissionModes,
  maxModeIdLength,
  maxModelIdLength,
  maxFavoritesBytes,
  favoritesEntityId,
  maxThinkingLevelIdLength,
  maxArchivedPageSessions,
  maxGetSessions,
  maxSettingsBytes,
  maxTitleLength,
  maxWorktreeBranchBytes,
  maxBranchNameBytes,
  settingsEntityId,
  type KnownItem,
} from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import type { AdapterEvent } from "./adapter.ts";
import { maxCatchUpSessions } from "./directory.ts";
import { maxProjects } from "./projects.ts";
import { maxQueued, maxSessions } from "./sessions.ts";
import { manyChanges } from "./test-adapters.ts";
import { setup, message } from "./sessions-test-support.ts";

describe("the directory's snapshot", () => {
  function longestPath(character: string): string {
    let path = "";
    while (Buffer.byteLength(path) < 4095) {
      const room = Math.min(4095 - Buffer.byteLength(path) - 1, 255);
      const part = character.repeat(Math.floor(room / Buffer.byteLength(character)));
      if (part === "") break;
      path += `/${part}`;
    }
    return path;
  }

  function largestMcp(uuid: (index: number) => string, max: number) {
    const servers = Array.from({ length: maxMcpServers }, (_, index) => {
      const secretEnv = Array.from({ length: 32 }, (_, i) => "VAR_" + i);
      const args = Array<string>(15).fill("a".repeat(4096));
      args.push("x");
      const server = {
        id: uuid(index),
        name: "server" + index,
        enabled: false,
        createdAt: max,
        updatedAt: max,
        transport: { kind: "command", command: "tool", args, env: {}, secretEnv },
      };
      args[15] = "a".repeat(1 + maxMcpServerBytes - Buffer.byteLength(JSON.stringify(server)));
      expect(Buffer.byteLength(JSON.stringify(server))).toBe(maxMcpServerBytes);
      return {
        ...server,
        status: "needs-secret",
        transport: {
          ...server.transport,
          secretEnv: secretEnv.map((name) => ({ name, set: false })),
        },
      };
    });
    const switches = Array.from({ length: maxMcpSwitches }, (_, i) => ({
      scope: i < 7 * maxMcpServers ? "agent" : "project",
      id: i < 7 * maxMcpServers ? String(Math.floor(i / maxMcpServers)).padStart(64, "a") : uuid(i),
      server: uuid(i % maxMcpServers),
      on: false,
    }));
    return mcpDirectorySchema.parse({ servers, switches });
  }

  const kinds = ["future mode", "subagent"];
  // Building and checking the largest allowed data took 5.4 seconds on a busy CI runner.
  test.each(kinds.flatMap((kind) => ['"', "🐋"].map((character) => ({ kind, character }))))(
    "the largest frames fit for $kind sessions with $character",
    ({ kind, character }) => {
      const child = kind === "subagent";
      expect(maxSessions).toBe(2000);
      expect(maxCatchUpSessions).toBe(maxSessions);
      const max = Number.MAX_SAFE_INTEGER;
      const uuid = (index: number) => `3b9e1f4a-62c8-4d0e-a7b5-${String(index).padStart(12, "0")}`;
      const mcp = largestMcp(uuid, max);
      const needsUser = {
        state: "needs-you",
        request: { id: uuid(0), kind: "question", at: max, seq: max },
      };
      const waitingForReset = {
        state: "working",
        request: null,
        limitWait: { resetsAt: max, action: "continue" },
      };
      expect(Buffer.byteLength(JSON.stringify(waitingForReset))).toBeLessThan(
        Buffer.byteLength(JSON.stringify(needsUser)),
      );
      const pullRequest = {
        number: max,
        state: "merged",
        checks: "pending",
        failed: 99_999,
        pending: 99_999,
        watch: { state: "paused", reason: "rate-limited", until: max, wakes: 5 },
      };
      expect(Buffer.byteLength(JSON.stringify({ pullRequest })) - 1).toBeLessThanOrEqual(200);
      const settingsData = {
        allowPortForwardStreams: false,
        agentSettingsAccess: "widened",
        agentAnswerScope: "started",
        subagentDepth: 8,
        subagentsRunning: 16,
        subagentFailures: 10,
        defaultPermissionMode: "m".repeat(maxModeIdLength),
        defaultProjectTrust: "untrusted",
      };
      const settingsPadding =
        maxSettingsBytes - Buffer.byteLength(JSON.stringify(settingsData)) - 20;
      const longestMode = permissionModes.reduce((a, b) => (a.length > b.length ? a : b));
      const path = longestPath(character);
      for (const [titleCharacter, holdCharacter, branchBytes] of [
        ["🐋", character, maxWorktreeBranchBytes],
        ['"', character, maxWorktreeBranchBytes],
        ["🐋", "🐋", maxBranchNameBytes],
      ] as const) {
        const session = (index: number, archived: boolean) => ({
          kind: "session",
          id: uuid(index),
          seq: max,
          data: {
            project: uuid(index % maxProjects),
            startedBy: uuid(index + maxSessions),
            ...(child && { parent: uuid(index + maxSessions) }),
            agent: "a".repeat(64),
            title: titleCharacter.repeat(maxTitleLength),
            ...(archived ? { state: "stopped", request: null } : needsUser),
            created: max,
            lastActivity: max,
            mode: kind === "future mode" ? "m".repeat(maxModeIdLength) : longestMode,
            model: "m".repeat(maxModelIdLength),
            thinkingLevel: "t".repeat(maxThinkingLevelIdLength),
            context: { used: max, limit: max },
            queue: { count: index < maxQueued / 10 ? 10 : 0, version: max },
            hold: archived
              ? null
              : { reason: holdCharacter.repeat(maxHoldReasonLength), until: max },
            unread: true,
            pinnedAt: archived ? null : max,
            snoozedUntil: archived ? null : max,
            ...(archived && { archivedAt: max }),
            pullRequest: {
              ...pullRequest,
              number: 2 ** 31 - 1,
              state: "draft",
              checks: "failed",
              watch: archived
                ? null
                : index < 20
                  ? pullRequest.watch
                  : {
                      state: "stopped",
                      reason: "five-wakes",
                      wakes: 5,
                    },
            },
            worktree: {
              branch: '"'.repeat(branchBytes),
              state: "missing",
            },
          },
        });
        const entities: unknown[] = [
          { kind: "mcp", id: "machine", seq: max, data: mcp },
          {
            kind: "favorites",
            id: favoritesEntityId,
            seq: max,
            data: { models: [], padding: "f".repeat(maxFavoritesBytes) },
          },
          {
            kind: "machine",
            id: uuid(0),
            seq: max,
            data: { name: "🐋".repeat(255), archivedSessions: max },
          },
          {
            kind: "settings",
            id: settingsEntityId,
            seq: max,
            data: { ...settingsData, padding: "s".repeat(settingsPadding) },
          },
        ];
        for (let index = 0; index < maxProjects; index++) {
          entities.push({
            kind: "project",
            id: uuid(index),
            seq: max,
            data: { name: "🐋".repeat(100), path, trust: "untrusted" },
          });
        }
        if (kind !== "future mode")
          for (let i = 0; i < 100; i++) {
            const summary = {
              kind: "schedule",
              id: String(i).padStart(22, "s"),
              seq: max,
              data: {
                enabled: false,
                nextDueAt: max,
                updatedAt: max,
                lastRun: { at: max, outcome: "interrupted" },
              },
            };
            expect(Buffer.byteLength(JSON.stringify(summary))).toBeLessThan(256);
            entities.push(summary);
          }
        const label = `${character} ${titleCharacter}`;
        for (const [reset, archived] of [
          [true, false],
          [false, false],
          [false, true],
        ] as const) {
          const rows = Array.from({ length: maxSessions }, (_, index) => session(index, archived));
          const frame = encodeMessage({
            type: "reply",
            id: max,
            result: { epoch: "e".repeat(100), seq: max, reset, entities: [...entities, ...rows] },
          });
          expect(frame.length, label).toBeLessThan(maxFrameLength);
          if (reset) {
            const change = encodeMessage({
              type: "event",
              name: "directory.changed",
              data: {
                epoch: "e".repeat(100),
                previous: max - 1,
                seq: max,
                entities: [...entities, ...rows],
              },
            });
            expect(change.length, label).toBeLessThan(maxFrameLength);
          }
        }
        const page = encodeMessage({
          type: "reply",
          id: max,
          result: {
            epoch: "e".repeat(100),
            sessions: Array.from({ length: maxArchivedPageSessions }, (_, index) =>
              session(index, true),
            ),
            next: { at: max, id: "i".repeat(200) },
          },
        });
        expect(page.length, label).toBeLessThan(maxFrameLength);
        const read = encodeMessage({
          type: "reply",
          id: max,
          result: {
            epoch: "e".repeat(100),
            sessions: Array.from({ length: maxGetSessions }, (_, index) => session(index, false)),
            missing: [],
          },
        });
        expect(read.length, label).toBeLessThan(maxFrameLength);
      }
    },
    30_000,
  );
});

describe("sizes of every kind, through the path that stores them", () => {
  const long = "x".repeat(200_000);
  const cut = `${"x".repeat(65_535)}…`;
  const output = "o".repeat(3 * 1024 * 1024);

  function stored(db: DatabaseSync): { item: KnownItem; bytes: number }[] {
    return db
      .prepare("SELECT body FROM timeline_items ORDER BY seq")
      .all()
      .map((row) => ({
        item: JSON.parse(String(row.body)) as KnownItem,
        bytes: Buffer.byteLength(String(row.body)),
      }));
  }

  test("each kind is fitted when it is stored, the turn end among them", async () => {
    const { running, report, db } = setup();
    const userText = "\u0001".repeat(100_000);
    await running(userText);
    const done = (tool: object) => ({ kind: "tool", tool, status: "done", duration: 1 });
    const events: AdapterEvent[] = [
      { type: "item-added", key: "a", content: { ...message("Hi", false), author: long } },
      {
        type: "item-added",
        key: "t",
        content: { kind: "thinking", text: "t".repeat(1_500_000), streaming: false },
      },
      {
        type: "item-added",
        key: "command",
        content: done({
          kind: "command",
          command: long,
          output,
          outputTruncated: false,
          exitCode: 0,
        }),
      },
      { type: "item-added", key: "read", content: done({ kind: "read", path: long, lines: null }) },
      {
        type: "item-added",
        key: "search",
        content: done({
          kind: "search",
          query: long,
          path: long,
          results: 1,
          output,
          outputTruncated: false,
        }),
      },
      {
        type: "item-added",
        key: "fetch",
        content: done({ kind: "fetch", url: long, output, outputTruncated: false }),
      },
      {
        type: "item-added",
        key: "other",
        content: done({
          kind: "other",
          name: long,
          summary: long,
          input: long,
          output,
          outputTruncated: false,
        }),
      },
      {
        type: "item-added",
        key: "edit",
        content: done({
          kind: "edit",
          changes: [{ ...manyChanges(1)[0], path: long }, ...manyChanges(10_000)],
          changesOmitted: 0,
        }),
      },
      { type: "turn-ended", outcome: "failed", error: "e".repeat(5_000_000) },
    ];
    for (const event of events) report(event);
    const items = stored(db);
    for (const { bytes } of items) expect(bytes).toBeLessThanOrEqual(maxItemBytes);
    const [user, agent, thinking, more, command, read, search, fetch, other, edit, turnEnd] =
      items.map(({ item }) => item);
    expect(items).toHaveLength(11);
    expect(user).toMatchObject({ kind: "user", text: userText });
    expect(agent).toMatchObject({ kind: "agent", author: cut, text: "Hi" });
    expect(thinking).toMatchObject({ kind: "thinking", streaming: false });
    expect(more).toMatchObject({ kind: "thinking", streaming: false });
    expect(
      [thinking, more].map((item) => (item as KnownItem & { kind: "thinking" }).text).join(""),
    ).toBe("t".repeat(1_500_000));
    const tail = (item: KnownItem | undefined) => {
      const tool = (item as KnownItem & { kind: "tool" }).tool as { output: string };
      expect(output.endsWith(tool.output)).toBe(true);
      expect(tool.output.length).toBeGreaterThan(700_000);
      return tool;
    };
    expect(command).toMatchObject({ tool: { command: cut, outputTruncated: true } });
    tail(command);
    expect(read).toMatchObject({ tool: { path: cut } });
    expect(search).toMatchObject({ tool: { query: cut, path: cut, outputTruncated: true } });
    tail(search);
    expect(fetch).toMatchObject({ tool: { url: cut, outputTruncated: true } });
    tail(fetch);
    expect(other).toMatchObject({
      tool: { name: cut, summary: cut, input: cut, outputTruncated: true },
    });
    tail(other);
    const changes = (edit as KnownItem & { kind: "tool" }).tool as {
      changes: { path: string; linesOmitted: number }[];
    };
    expect(changes.changes[0]?.path).toBe(cut);
    expect(changes.changes.some((change) => change.linesOmitted > 0)).toBe(true);
    expect(turnEnd).toEqual(
      expect.objectContaining({
        kind: "turn-end",
        outcome: "failed",
        error: `${"e".repeat(65_535)}…`,
      }),
    );
  });
});
