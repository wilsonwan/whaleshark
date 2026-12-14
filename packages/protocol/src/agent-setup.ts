import { z } from "zod";
import { agentStateSchema, httpsAddress } from "./agents.ts";
import { agentIdSchema } from "./directory.ts";
import { boundedText, safeCount } from "./messages.ts";

export const maxSetupTextBytes = 256 * 1024;
export const maxSetupOutputBytes = 64 * 1024;
export const maxSetupLinkLength = 2048;
export const maxActiveSetups = 4;
export const maxEndedSetups = 8;

const action = z.enum(["install", "signIn"]);
const run = z.uuid();
const encoder = new TextEncoder();
const bytes = (limit: number) =>
  z.string().refine((text) => text.length <= limit && encoder.encode(text).length <= limit);

const summary = z.object({
  id: run,
  agent: agentIdSchema,
  action,
  state: z.enum(["running", "succeeded", "failed", "stopped", "timed-out"]),
  started: safeCount(),
  ended: safeCount().nullable(),
  exitCode: z.int().nullable(),
  check: agentStateSchema.nullable(),
});

export type SetupRun = z.output<typeof summary>;

function consistent(value: SetupRun) {
  return value.state === "running"
    ? value.ended === null && value.check === null && value.exitCode === null
    : value.ended !== null && value.check !== null;
}

const changed = z.object({ run: summary.refine(consistent) });
const listed = summary
  .extend({ text: bytes(maxSetupTextBytes).optional() })
  .refine(
    (value) =>
      consistent(value) &&
      (value.text === undefined || (value.action === "install" && value.state === "running")),
  );
const empty = z.object({});
export const setupLinkSchema = httpsAddress(maxSetupLinkLength);

export const setupLineSchema = boundedText(4096).refine(
  (line) => !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(line),
);
const setupKey = z.enum(["enter", "up", "down"]);
export type SetupKey = z.output<typeof setupKey>;

export const setupMethods = {
  "agents.setupStart": {
    params: z.object({ agent: agentIdSchema, action, provider: z.string().optional() }),
    result: changed,
  },
  "agents.setupInput": {
    params: z.union([
      z.object({ run, text: setupLineSchema, key: z.never().optional() }),
      z.object({ run, key: setupKey, text: z.never().optional() }),
    ]),
    result: empty,
  },
  "agents.setupStop": { params: z.object({ run }), result: empty },
  "agents.setupRuns": {
    params: empty,
    result: z.object({
      runs: z
        .array(listed)
        .max(maxActiveSetups + maxEndedSetups)
        .refine((runs) => {
          const active = runs.filter((entry) => entry.state === "running");
          return (
            active.length <= maxActiveSetups &&
            runs.length - active.length <= maxEndedSetups &&
            active.filter((entry) => entry.action === "install").length <= 1
          );
        }),
    }),
  },
};

export const setupEvents = {
  "agents.setupChanged": { data: changed },
  "agents.setupOutput": {
    data: z.object({
      run,
      text: bytes(maxSetupOutputBytes),
      link: setupLinkSchema.optional(),
      replace: z.literal(true).optional(),
    }),
  },
};
