import { plainText } from "./clean-text.ts";
import { readClaudeLimits } from "./claude-code-limits.ts";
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
      false,
      plainText,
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

  test("a default model says so, an empty description is null, and a model with no levels has none", () => {
    expect(claudeCodeModel(row({ description: "" }), true, plainText)).toEqual({
      id: "claude-x",
      name: "Claude X",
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
    expect(
      claudeCodeModel(row({ supportedEffortLevels: levels }), false, plainText).thinkingLevels,
    ).toEqual([
      { id: "high", name: "High" },
      { id: "ultra", name: "ultra" },
      { id: "low", name: "Low" },
    ]);
  });

  test(`at most ${maxThinkingLevels} levels are kept`, () => {
    const levels = Array.from({ length: maxThinkingLevels + 3 }, (_, index) => `l${index}`);
    const model = claudeCodeModel(
      row({ supportedEffortLevels: levels as ModelInfo["supportedEffortLevels"] }),
      false,
      plainText,
    );
    expect(model.thinkingLevels).toHaveLength(maxThinkingLevels);
    expect(agentModelSchema.safeParse(model).success).toBe(true);
  });

  test("a long name and description are cut to the protocol's lengths, and control characters in them become spaces", () => {
    const name = "n".repeat(maxModelNameLength + 10);
    const description = "d".repeat(maxModelDescriptionLength + 10);
    const model = claudeCodeModel(row({ displayName: name, description }), false, plainText);
    expect(model).toMatchObject({
      name: cutString(name, maxModelNameLength),
      description: cutString(description, maxModelDescriptionLength),
    });
    expect(agentModelSchema.safeParse(model).success).toBe(true);
    expect(
      claudeCodeModel(
        row({ displayName: "Claude\u001b[31m X\u0085", description: "one\ntwo" }),
        false,
        plainText,
      ),
    ).toMatchObject({ name: "Claude [31m X ", description: "one two" });
  });

  test("a value that breaks the id rule is passed on as it is, for the server to drop", () => {
    const model = claudeCodeModel(row({ value: "has space" }), false, plainText);
    expect(model.id).toBe("has space");
    expect(agentModelSchema.safeParse(model).success).toBe(false);
  });

  test(`at most ${maxModels} rows are read`, () => {
    const list = Array.from({ length: maxModels + 5 }, (_, index) => row({ value: `m${index}` }));
    const models = claudeCodeModels(list, plainText);
    expect(models).toHaveLength(maxModels);
    expect(models.at(-1)?.id).toBe(`m${maxModels - 1}`);
  });
});

describe("the default model of a listing", () => {
  const pointer = (resolvedModel?: string) => row({ value: "default", resolvedModel });
  const opus = row({ value: "opus", resolvedModel: "claude-opus-5-5" });
  const wide = row({ value: "opus[1m]", resolvedModel: "claude-opus-5-5[1m]" });
  const sonnet = row({ value: "sonnet", resolvedModel: "claude-sonnet-5-5" });
  const listed = (...list: ModelInfo[]) =>
    claudeCodeModels(list, plainText).map(
      (model) => `${String(model.id)}${model.default ? " *" : ""}`,
    );

  test("the default entry is left out, and the model it resolves to, or a model listed by that id, is the default, the same context window first", () => {
    expect(listed(pointer("claude-opus-5-5"), opus, sonnet)).toEqual(["opus *", "sonnet"]);
    expect(listed(sonnet, opus, pointer("claude-sonnet-5-5"))).toEqual(["sonnet *", "opus"]);
    expect(listed(pointer("claude-x"), sonnet, row({}))).toEqual(["sonnet", "claude-x *"]);
    expect(listed(pointer("claude-opus-5-5[1m]"), opus, wide)).toEqual(["opus", "opus[1m] *"]);
    expect(listed(pointer("claude-opus-5-5"), wide, opus)).toEqual(["opus[1m]", "opus *"]);
    expect(listed(pointer("claude-opus-5-5[1m]"), opus, sonnet)).toEqual(["opus *", "sonnet"]);
  });

  test("no model is the default when the entry names none, an unlisted one, or one of several", () => {
    expect(listed(pointer(), opus, sonnet)).toEqual(["opus", "sonnet"]);
    expect(listed(pointer("claude-opus-5"), opus, sonnet)).toEqual(["opus", "sonnet"]);
    expect(listed(pointer("claude-opus-5-5[2m]"), opus, wide)).toEqual(["opus", "opus[1m]"]);
    expect(listed(opus, sonnet)).toEqual(["opus", "sonnet"]);
  });
});

describe("what Claude Code says is in effect", () => {
  const effort: Partial<ModelInfo> = { supportedEffortLevels: ["low", "medium", "high"] };
  const list = [
    row({ value: "default", resolvedModel: "claude-opus-5-5" }),
    row({ value: "opus", resolvedModel: "claude-opus-5-5", ...effort }),
    row({ value: "sonnet", resolvedModel: "claude-sonnet-5-5", ...effort }),
    row({ value: "haiku", resolvedModel: "claude-haiku-4-5" }),
  ];
  const listed = (levels: Record<string, string>, model?: string) =>
    claudeCodeModels(list, plainText, { model, levels: new Map(Object.entries(levels)) }).map(
      ({ id, default: isDefault, defaultThinkingLevel }) => [id, isDefault, defaultThinkingLevel],
    );

  test("each model has its own level, and a saved model wins over the default entry", () => {
    expect(listed({ opus: "medium", sonnet: "high" }, "claude-sonnet-5-5")).toEqual([
      ["opus", false, "medium"],
      ["sonnet", true, "high"],
      ["haiku", false, null],
    ]);
  });

  test("a level the model does not offer, or that is not stated, stays unknown", () => {
    expect(listed({ opus: "max", haiku: "low" })).toEqual([
      ["opus", true, null],
      ["sonnet", false, null],
      ["haiku", false, null],
    ]);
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
        clean: plainText,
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
      clean: plainText,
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
      clean: plainText,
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
    expect(await listing).toEqual(
      standInModels
        .slice(1)
        .map((info) =>
          claudeCodeModel(info as ModelInfo, info.value === "stand-in-large", plainText),
        ),
    );
    expect(pids).toHaveLength(1);
    expect(isRunning(pids[0] as number)).toBe(false);
    expect(readdirSync(root)).toEqual(["home"]);
    expect(existsSync(join(home, ".claude-stand-in"))).toBe(false);
  });

  test("the model and the levels the person saved are the defaults, and other levels are Claude Code's own", async () => {
    const { listing } = list(new AbortController().signal, "states-settings");
    expect(
      (await listing).map((model) => [model.id, model.default, model.defaultThinkingLevel]),
    ).toEqual([
      ["stand-in-large", false, "high"],
      ["stand-in-small", false, null],
      ["stand-in-refused", true, "low"],
    ]);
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
      `let first = true;
      process.stdin.on("data", (data) => {
        const { request_id } = JSON.parse(String(data).split("\\n")[0]);
        if (!first)
          return process.stdout.write(JSON.stringify({ type: "control_response", response: {
            subtype: "error", request_id, error: "Not supported",
          } }) + "\\n");
        first = false;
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
      clean: plainText,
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
