import { claudeResets, readClaudeLimits } from "./claude-code-limits.ts";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModelInfo } from "@anthropic-ai/claude-agent-sdk";
import {
  agentModelSchema,
  maxModelDescriptionLength,
  maxModelNameLength,
  maxModels,
  maxThinkingLevels,
} from "@whaleshark/protocol";
import { afterEach, beforeEach, describe, expect, test } from "vite-plus/test";
import { claudeCodeModel, claudeCodeModels, listClaudeCodeModels } from "./claude-code-models.ts";
import { maxLine } from "./claude-code-process.ts";
import { standInModels } from "./claude-code-stand-in-scripts.ts";
import { cutString } from "./item-size.ts";
import { isRunning } from "./test-session-server.ts";
import { standIn, standInVersion, type StandInFlag } from "./test-setups.ts";

const row = (fields: Partial<ModelInfo>): ModelInfo => ({
  value: "claude-x",
  displayName: "Claude X",
  description: "A model",
  ...fields,
});

describe("claudeCodeModel", () => {
  test("its value, display name and description, with every effort level named, in Claude Code's order", () => {
    const model = claudeCodeModel(
      row({
        supportsFastMode: true,
        supportsEffort: true,
        supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"],
      }),
    );
    expect(model).toEqual({
      id: "claude-x",
      name: "Claude X",
      description: "A model",
      default: false,
      fast: true,
      thinkingLevels: [
        { id: "low", name: "Low" },
        { id: "medium", name: "Medium" },
        { id: "high", name: "High" },
        { id: "xhigh", name: "Extra high" },
        { id: "max", name: "Max" },
      ],
      defaultThinkingLevel: null,
    });
    expect(agentModelSchema.safeParse(model).success).toBe(true);
  });

  test("the row whose value is default is the default, an empty description is null, and a model with no levels has none", () => {
    expect(
      claudeCodeModel(
        row({ value: "default", displayName: "Default (recommended)", description: "" }),
      ),
    ).toEqual({
      id: "default",
      name: "Default (recommended)",
      description: null,
      default: true,
      thinkingLevels: [],
      defaultThinkingLevel: null,
    });
  });

  test("a level Claude Code adds later keeps its id as its name, and levels that repeat or break the id rule are dropped", () => {
    const levels = [
      "high",
      "ultra",
      "high",
      "with space",
      "",
      "low",
    ] as ModelInfo["supportedEffortLevels"];
    expect(claudeCodeModel(row({ supportedEffortLevels: levels })).thinkingLevels).toEqual([
      { id: "high", name: "High" },
      { id: "ultra", name: "ultra" },
      { id: "low", name: "Low" },
    ]);
  });

  test(`at most ${maxThinkingLevels} levels are kept`, () => {
    const levels = Array.from({ length: maxThinkingLevels + 3 }, (_, index) => `l${index}`);
    const model = claudeCodeModel(
      row({ supportedEffortLevels: levels as ModelInfo["supportedEffortLevels"] }),
    );
    expect(model.thinkingLevels).toHaveLength(maxThinkingLevels);
    expect(agentModelSchema.safeParse(model).success).toBe(true);
  });

  test("a long name and description are cut to the protocol's lengths", () => {
    const name = "n".repeat(maxModelNameLength + 10);
    const description = "d".repeat(maxModelDescriptionLength + 10);
    const model = claudeCodeModel(row({ displayName: name, description }));
    expect(model).toMatchObject({
      name: cutString(name, maxModelNameLength),
      description: cutString(description, maxModelDescriptionLength),
    });
    expect(agentModelSchema.safeParse(model).success).toBe(true);
  });

  test("control characters in a name and a description become spaces", () => {
    expect(
      claudeCodeModel(row({ displayName: "Claude\u001b[31m X\u0085", description: "one\ntwo" })),
    ).toMatchObject({ name: "Claude [31m X ", description: "one two" });
  });

  test("a value that breaks the id rule is passed on as it is, for the server to drop", () => {
    const model = claudeCodeModel(row({ value: "has space" }));
    expect(model.id).toBe("has space");
    expect(agentModelSchema.safeParse(model).success).toBe(false);
  });

  test(`at most ${maxModels} rows are read`, () => {
    const list = Array.from({ length: maxModels + 5 }, (_, index) => row({ value: `m${index}` }));
    const models = claudeCodeModels(list);
    expect(models).toHaveLength(maxModels);
    expect(models.at(-1)?.id).toBe(`m${maxModels - 1}`);
  });
});

describe("listClaudeCodeModels", () => {
  let root: string;
  let home: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "ws-models-"));
    home = join(root, "home");
    mkdirSync(home);
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  test("an isolated usage request reads plan windows without a prompt, transcript scan or saved conversation", async () => {
    const pids: number[] = [];
    const read = (...flags: StandInFlag[]) =>
      readClaudeLimits({
        program: standIn(standInVersion, ...flags),
        env: { HOME: home, PATH: process.env.PATH ?? "" },
        parent: root,
        signal: new AbortController().signal,
        processes: { add: (pid) => pids.push(pid), remove: () => {} },
      });
    const limits = await read();
    expect(limits).toMatchObject({
      plan: "pro",
      banked: null,
      windows: [
        {
          id: "five-hour",
          percentUsed: 29.4,
          resetsAt: Date.parse("2026-10-02T03:00:00Z"),
          lengthMs: 18000000,
        },
        { id: "weekly", percentUsed: null, resetsAt: null, lengthMs: 604800000 },
        { id: "weekly-sonnet", percentUsed: 100, resetsAt: null, scope: "Sonnet" },
        { id: "weekly-oauth-apps", scope: "OAuth apps" },
        { scope: "Fable", percentUsed: 29.4, weeklyShare: 15 },
      ],
    });
    await expect(read("no-limits")).rejects.toThrow(
      "Claude Code reports no plan limits for this sign-in",
    );
    expect(pids).toHaveLength(2);
    expect(pids.some((pid) => isRunning(pid))).toBe(false);
    expect(readdirSync(root)).toEqual(["home"]);
    expect(existsSync(join(home, ".claude-stand-in"))).toBe(false);
  });

  test("aborting a plan reading closes the child and removes the isolated folder", async () => {
    const controller = new AbortController();
    const pids: number[] = [];
    const reading = readClaudeLimits({
      program: standIn(standInVersion, "mute"),
      env: { HOME: home, PATH: process.env.PATH ?? "" },
      parent: root,
      signal: controller.signal,
      processes: { add: (pid) => pids.push(pid), remove: () => {} },
    });
    await expect.poll(() => pids.length, { timeout: 20000 }).toBe(1);
    controller.abort();
    await expect(reading).rejects.toThrow("Claude Code could not read the plan limits");
    expect(isRunning(pids[0]!)).toBe(false);
    expect(readdirSync(root)).toEqual(["home"]);
  });

  function list(signal: AbortSignal, ...flags: StandInFlag[]) {
    const pids: number[] = [];
    const listing = listClaudeCodeModels({
      program: standIn(standInVersion, ...flags),
      env: { PATH: process.env.PATH ?? "", HOME: home },
      signal,
      processes: { add: (pid) => pids.push(pid), remove: () => {} },
      parent: root,
    });
    return { listing, pids };
  }

  test("reads the stand-in's three models, then its process is gone, its folder removed, and no conversation recorded", async () => {
    const { listing, pids } = list(new AbortController().signal);
    expect(await listing).toEqual(standInModels.map((info) => claudeCodeModel(info as ModelInfo)));
    expect(pids).toHaveLength(1);
    expect(isRunning(pids[0] as number)).toBe(false);
    expect(readdirSync(root)).toEqual(["home"]);
    expect(existsSync(join(home, ".claude-stand-in"))).toBe(false);
  });

  test("a listing that does not answer rejects when aborted, and its process is gone and its folder removed", async () => {
    const controller = new AbortController();
    const { listing, pids } = list(controller.signal, "mute");
    const settled = listing.then(
      () => "listed",
      () => "rejected",
    );
    await expect.poll(() => pids.length, { timeout: 20_000 }).toBe(1);
    controller.abort();
    expect(await settled).toBe("rejected");
    expect(isRunning(pids[0] as number)).toBe(false);
    expect(readdirSync(root)).toEqual(["home"]);
  });

  test("an answer on a line over 8 MiB is left out, and the next one is read", async () => {
    const script = join(root, "long.mjs");
    writeFileSync(
      script,
      `process.stdin.once("data", (data) => {
        const { request_id } = JSON.parse(String(data).split("\\n")[0]);
        const answer = (value, displayName) =>
          process.stdout.write(JSON.stringify({ type: "control_response", response: {
            subtype: "success", request_id,
            response: { commands: [], agents: [], models: [{ value, displayName, description: "" }] },
          } }) + "\\n");
        answer("long", "x".repeat(${maxLine}));
        answer("short", "Short");
      });`,
    );
    const models = await listClaudeCodeModels({
      program: { command: process.execPath, args: [script] },
      env: { PATH: process.env.PATH ?? "", HOME: home },
      signal: new AbortController().signal,
      processes: { add: () => {}, remove: () => {} },
      parent: root,
    });
    expect(models.map((model) => model.id)).toEqual(["short"]);
  });

  test("an aborted signal starts nothing", async () => {
    const controller = new AbortController();
    controller.abort();
    const { listing, pids } = list(controller.signal);
    await expect(listing).rejects.toThrow();
    expect(pids).toEqual([]);
    expect(readdirSync(root)).toEqual(["home"]);
  });
});

test("Claude reset counts exclude paused and expired grants and preserve unknown balances", () => {
  const grant = { usable_now: true, resets_left: 2 };
  const count = (grants: unknown[]) =>
    claudeResets({ cedar_ember: { grants } }, Date.parse("2026-12-15T00:00:00Z")).banked;
  expect(claudeResets({ cedar_ember: null }, 0).banked).toBeNull();
  expect(count([])).toBe(0);
  expect(
    count([
      grant,
      { ...grant, resets_left: 1 },
      { ...grant, paused: true },
      { ...grant, usable_now: false },
      { ...grant, ends_at: "2026-12-14T00:00:00Z" },
    ]),
  ).toBe(3);
});

test("Claude exposes usable reset types and expiries independently of redemption order", () => {
  const grant = { id: "a", type: "weekly", usable_now: true, resets_left: 2 };
  const grants = [
    grant,
    { ...grant, id: "b", gives_back_weekly: true, ends_at: "2027-01-01T00:00:00Z" },
  ];
  const read = (id: string) =>
    claudeResets({ cedar_ember: { eligible: true, grants, next_grant_id: id } }, 0);
  expect(read("a")).toEqual({
    banked: 4,
    credits: [
      { kind: "weekly", count: 2, expiresAt: null },
      { kind: "fable", count: 2, expiresAt: Date.UTC(2027, 0, 1) },
    ],
  });
  expect(read("c")).toEqual(read("a"));
});

test("Claude reports the scope of untyped reset grants from the windows they clear", () => {
  const grants = [["five_hour"], ["seven_day_opus"], ["five_hour", "seven_day"]].map((clears) => ({
    clears,
    usable_now: true,
    resets_left: 1,
  }));
  const reading = claudeResets({ cedar_ember: { grants } }, 0);
  expect(reading.credits?.map((c) => c.kind)).toEqual(["session", "weekly", "full"]);
  expect(claudeResets({ cedar_ember: { eligible: false, grants } }, 0)).toEqual({ banked: null });
});
