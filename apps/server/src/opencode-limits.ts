import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { z } from "zod";
import { maxLimitWindows, type Limits, type LimitWindow } from "@whaleshark/protocol";
import type { CheckOptions } from "./adapter.ts";
import { killGraceMs, killProcessGroup } from "./agent-process.ts";
import { log } from "./log.ts";
import type { OpenCodeProgram } from "./opencode-process.ts";

const failed = "OpenCode could not read the plan limits.";
const amount = z.number().nonnegative();
const reset = z.int().nonnegative().nullish();
const meter = z.object({ percent: amount.nullish(), resetsAt: reset });
const budget = z.object({
  id: z.string().min(1),
  scope: z.enum(["each", "combined"]),
  per: z.enum(["set", "model"]),
  limit: z.number().positive(),
  spent: amount.nullish(),
  resetsAt: reset,
  models: z.array(z.unknown()).optional(),
});
const model = z.object({
  providerID: z.string().min(1),
  modelID: z.string().min(1),
  name: z.string().min(1),
  spent: amount.nullish(),
});
const reply = z.object({
  data: z.object({
    workspace: z.object({ id: z.string().min(1) }),
    go: z
      .object({
        rolling: z.unknown().optional(),
        weekly: z.unknown().optional(),
        monthly: z.unknown().optional(),
      })
      .optional(),
    budgets: z.array(z.unknown()),
  }),
});
const goWindows = [
  ["rolling", "Five hours", 5 * 3_600_000],
  ["weekly", "Weekly", 7 * 86_400_000],
  ["monthly", "Monthly", null],
] as const;

function limits(value: unknown): Limits {
  const { go, budgets } = reply.parse(value).data;
  const windows = new Map<string, LimitWindow>();
  let dropped = 0;
  function add(window: LimitWindow) {
    if (
      windows.size >= maxLimitWindows ||
      windows.has(window.id) ||
      (window.percentUsed === null && window.resetsAt === null)
    )
      dropped++;
    else windows.set(window.id, window);
  }
  if (go) {
    for (const [key, label, lengthMs] of goWindows) {
      const row = meter.safeParse(go[key]);
      if (!row.success) {
        dropped++;
        continue;
      }
      add({
        id: "go-" + key,
        label,
        lengthMs,
        scope: null,
        percentUsed: row.data.percent ?? null,
        resetsAt: row.data.resetsAt ?? null,
      });
    }
  }
  for (const row of budgets) {
    const parsed = budget.safeParse(row);
    if (!parsed.success) {
      dropped++;
      continue;
    }
    const rule = parsed.data;
    function addBudget(key: string[], label: string, spent?: number | null) {
      const id = createHash("sha256")
        .update(JSON.stringify([rule.id, ...key]))
        .digest("base64url");
      add({
        id: "budget-" + id,
        label,
        scope: rule.scope === "each" ? "Personal" : "Shared",
        percentUsed: spent == null ? null : Math.min(1, spent / rule.limit) * 100,
        resetsAt: rule.resetsAt ?? null,
        lengthMs: null,
      });
    }
    if (rule.per === "set") {
      addBudget([], "Console budget", rule.spent);
      continue;
    }
    if (!rule.models?.length) {
      dropped++;
      continue;
    }
    for (const entry of rule.models) {
      const item = model.safeParse(entry);
      if (!item.success) {
        dropped++;
        continue;
      }
      const { providerID, modelID, name, spent } = item.data;
      addBudget([providerID, modelID], name, spent);
    }
  }
  if (dropped) log(`Dropped ${dropped} invalid or excess OpenCode plan windows`);
  if (!windows.size) throw new Error(failed);
  return { plan: go ? "OpenCode Go" : null, banked: null, windows: [...windows.values()] };
}

async function waitForGroup(pid: number) {
  const deadline = Date.now() + killGraceMs;
  for (;;) {
    try {
      process.kill(-pid, 0);
    } catch {
      return;
    }
    if (Date.now() >= deadline) throw new Error(failed);
    await wait(10);
  }
}

async function query(program: OpenCodeProgram, { env, signal }: CheckOptions, folder: string) {
  signal.throwIfAborted();
  const policies = ["mcp.use", "plugin.use"].map((action) => ({
    action,
    resource: "*",
    effect: "deny",
  }));
  const child = spawn(
    program.command,
    [...program.args, "api", "--standalone", "experimental.usage.limits"],
    {
      cwd: folder,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...env,
        OPENCODE_CONFIG: undefined,
        OPENCODE_PTY_HANDOFF: undefined,
        OPENCODE_CONFIG_DIR: folder,
        OPENCODE_CONFIG_PROJECT_DISABLE: "1",
        OPENCODE_DISABLE_CLAUDE_CODE: "1",
        OPENCODE_CONFIG_CONTENT: JSON.stringify({ plugins: [], policies }),
      },
    },
  );
  const chunks: Buffer[] = [];
  let stdout = 0;
  let stderr = 0;
  let invalid = false;
  const kill = () => {
    if (child.pid !== undefined) killProcessGroup(child.pid);
  };
  const stop = () => {
    invalid = true;
    kill();
  };
  signal.addEventListener("abort", stop, { once: true });
  child.once("error", stop);
  child.once("exit", kill);
  child.stdout.on("error", stop).on("data", (chunk: Buffer) => {
    stdout += chunk.length;
    if (stdout > 256 * 1024) stop();
    else chunks.push(chunk);
  });
  child.stderr.on("error", stop).on("data", (chunk: Buffer) => {
    stderr += chunk.length;
    if (stderr > 64 * 1024) stop();
  });
  const code = await new Promise<number | null>((resolve) => child.once("close", resolve));
  signal.removeEventListener("abort", stop);
  if (child.pid !== undefined) await waitForGroup(child.pid);
  if (signal.aborted || invalid || code !== 0) throw new Error(failed);
  return limits(
    JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))),
  );
}

export async function readOpenCodeLimits(
  program: OpenCodeProgram | undefined,
  options: CheckOptions,
): Promise<Limits> {
  try {
    if (!program) throw new Error(failed);
    options.signal.throwIfAborted();
    const folder = await mkdtemp(join(tmpdir(), "whaleshark-opencode-"));
    try {
      return await query(program, options, folder);
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  } catch {
    throw new Error(failed);
  }
}
