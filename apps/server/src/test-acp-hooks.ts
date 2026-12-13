import { z } from "zod";
import { log } from "./log.ts";
import type { AcpHooks } from "./acp-hooks.ts";
import type { Version } from "./agent-versions.ts";
import { copilot } from "./copilot.ts";

export const acpTestMinimumVersion: Version = [1, 0, 0];

export const acpTest: AcpHooks = {
  id: "acptest",
  name: "ACP test agent",
  program: { file: "acp-test-agent" },
  args: ["serve-acp"],
  minimumVersion: "acptest",
};

export const simulatedCopilot: AcpHooks = {
  ...copilot,
  modes: { ask: "interactive", auto: "assisted", "full-access": "app" },
  modeAllowed: (mode, options) =>
    mode !== "full-access" || copilot.modeAllowed?.(mode, options) === true,
};

export const conversationHooks: AcpHooks = {
  ...acpTest,
  modes: { ask: "default", "full-access": "app" },
  fullAccessBase: "accept-edits",
  models: true,
  inspectLevels: true,
  defaults: { model: "one", level: (id) => (id === "four" ? null : "low") },
  compactCommand: "compact",
  commands: true,
  contextUsage: true,
  images: true,
  files: true,
  hiddenCommands: ["unsafe"],
  steer: {
    metadata: (token) => ({ receipt: token }),
    receipt: (update) =>
      update.sessionUpdate === "accepted" && typeof update.token === "string"
        ? update.token
        : undefined,
  },
};

const quota = z.object({
  plan: z.string().nullable(),
  windows: z.array(z.unknown()),
});
const meter = z.object({
  id: z.string(),
  label: z.string(),
  scope: z.string().nullable().default(null),
  percentUsed: z.number().nullable().default(null),
  resetsAt: z.number().nullable().default(null),
  lengthMs: z.number().nullable().default(null),
});
const stop = z.object({ reason: z.literal("quota"), resetsAt: z.int().nonnegative().nullable() });

export const usageHooks: AcpHooks = {
  ...conversationHooks,
  reportsCost: true,
  async readLimits(run) {
    const reply = quota.parse(JSON.parse(await run(["usage", "--json"])));
    const windows = reply.windows.flatMap((value) => {
      const parsed = meter.safeParse(value);
      return parsed.success ? [parsed.data] : [];
    });
    const dropped = reply.windows.length - windows.length;
    if (dropped) log(`Dropped ${dropped} malformed test plan windows`);
    return { plan: reply.plan, banked: null, windows };
  },
  limitStop({ code, data }) {
    if (code !== -32070) return null;
    const { resetsAt } = stop.parse(data);
    return { resetsAt };
  },
};
