import { acpAuthentication } from "./custom-acp.ts";
import { z } from "zod";
import { agentStateSchema, httpsAddress, maxAgents } from "./agents.ts";
import { agentIdSchema, modelIdSchema } from "./directory.ts";
import { boundedText, safeCount } from "./messages.ts";

export const maxSetupTextBytes = 256 * 1024;
export const maxSetupOutputBytes = 64 * 1024;
export const maxSetupLinkLength = 2048;
export const maxActiveSetups = 4;
export const maxEndedSetups = 8;
export const maxSetupReasonLength = 400;
export const maxSetupLogBytes = 32 * 1024;
export const maxSetupQuestionLength = 300;
export const maxSetupOptions = 30;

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
  apiKeyFailed: z.literal(true).optional(),
  /** An install that starts when the one before it has ended. */
  waiting: z.literal(true).optional(),
  /** For an install that failed or timed out: what went wrong and what to do, for people. */
  reason: boundedText(maxSetupReasonLength).optional(),
});

export type SetupRun = z.output<typeof summary>;

function consistent(value: SetupRun) {
  if (value.apiKeyFailed && (value.action !== "signIn" || value.state !== "failed")) return false;
  if (value.waiting && (value.action !== "install" || value.state !== "running")) return false;
  if (value.reason && (value.action !== "install" || value.state === "running")) return false;
  return value.state === "running"
    ? value.ended === null && value.check === null && value.exitCode === null
    : value.ended !== null && value.check !== null;
}

const changed = z.object({ run: summary.refine(consistent) });
const listed = summary
  .extend({
    text: bytes(maxSetupTextBytes).optional(),
    /** The end of the output of an install that failed or timed out. */
    log: bytes(maxSetupLogBytes).optional(),
  })
  .refine(
    (value) =>
      consistent(value) &&
      (value.text === undefined || (value.action === "install" && value.state === "running")) &&
      (value.log === undefined || (value.action === "install" && value.state !== "running")),
  );
const empty = z.object({});
export const setupLinkSchema = httpsAddress(maxSetupLinkLength);

export const setupLineSchema = boundedText(4096).refine(
  (line) => !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(line),
);
const setupKey = z.enum(["enter", "up", "down", "left", "right", "tab", "escape"]);
export type SetupKey = z.output<typeof setupKey>;

const question = boundedText(maxSetupQuestionLength);
const setupStep = z.object({
  /** Goes up with each step of a run. An answer to a choice names it. */
  step: safeCount(),
  /** A code to type on the page that the agent's link opens. */
  code: boundedText(64).optional(),
  /** What the agent wants to know now, in its own words. Absent while there is nothing to answer. */
  ask: z
    .discriminatedUnion("kind", [
      z.object({
        kind: z.literal("line"),
        question,
        secret: z.boolean(),
        /** Whether an empty line is an answer too. */
        optional: z.literal(true).optional(),
      }),
      z.object({
        kind: z.literal("choice"),
        question,
        options: z.array(question).min(2).max(maxSetupOptions),
      }),
      /** It seems to wait for something that only its output shows. */
      z.object({ kind: z.literal("unknown") }),
    ])
    .optional(),
  /** The last thing the agent wrote before it ended without a sign-in. */
  problem: question.optional(),
});
export type SetupStep = z.output<typeof setupStep>;

export const setupProviderId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/);
export const providerApiKinds = [
  "openai-completions",
  "openai-responses",
  "anthropic-messages",
  "google-generative-ai",
] as const;
export const setupProviderConfig = z
  .strictObject({
    id: setupProviderId,
    baseUrl: z
      .string()
      .max(2048)
      .refine((value) => {
        if (!/^https?:\/\//i.test(value) || /[\s\p{Cc}\\]/u.test(value) || !URL.canParse(value))
          return false;
        const url = new URL(value);
        return !url.username && !url.password && !url.search && !url.hash;
      }),
    api: z.enum(providerApiKinds),
    models: z
      .array(
        z
          .string()
          .min(1)
          .max(98)
          .regex(/^[^\s\p{Cc}]+$/u),
      )
      .min(1)
      .max(100)
      .refine((ids) => new Set(ids).size === ids.length),
  })
  .refine(({ id, models }) =>
    models.every((model) => modelIdSchema.safeParse(id + "/" + model).success),
  );
export const maxSetupProviders = 512;
export const maxSetupProviderName = 64;
export const setupProviderList = z
  .array(
    z.object({
      id: setupProviderId,
      /** Its name for people. Absent from older servers, and where only the id is known. */
      name: boundedText(maxSetupProviderName).optional(),
      account: z.boolean(),
      apiKey: z.boolean(),
      removable: z.boolean(),
    }),
  )
  .max(maxSetupProviders);
export type SetupProviderList = z.output<typeof setupProviderList>;
export const setupMethods = {
  "agents.setupProviders": {
    params: z.discriminatedUnion("action", [
      z.strictObject({ agent: agentIdSchema, action: z.literal("list") }),
      z.strictObject({
        agent: agentIdSchema,
        action: z.literal("add"),
        provider: setupProviderConfig,
      }),
      z.strictObject({ agent: agentIdSchema, action: z.literal("remove"), id: setupProviderId }),
    ]),
    result: z.object({ providers: setupProviderList }),
  },
  "agents.setupStart": {
    params: z
      .object({
        agent: agentIdSchema,
        action,
        apiKey: z.literal(true).optional(),
        provider: z.string().optional(),
        acpMethod: acpAuthentication.shape.id.optional(),
      })
      .refine(
        (row) =>
          row.acpMethod === undefined || (row.action === "signIn" && !row.provider && !row.apiKey),
      ),
    result: changed,
  },
  "agents.setupInput": {
    params: z.union([
      z.object({
        run,
        text: setupLineSchema,
        /** Whether it is typed as it is, without Enter after it. */
        raw: z.literal(true).optional(),
        key: z.never().optional(),
      }),
      z.object({ run, key: setupKey, text: z.never().optional() }),
      z.object({
        run,
        /** The place in the options of the step `step`, from 0. */
        choice: z
          .int()
          .min(0)
          .max(maxSetupOptions - 1),
        step: safeCount(),
        text: z.never().optional(),
        key: z.never().optional(),
      }),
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
      /** Installs that wait for the one in `runs`, in their order. Absent from older servers. */
      waiting: z.array(summary.refine(consistent)).max(maxAgents).optional(),
    }),
  },
};

export const setupEvents = {
  "agents.setupChanged": { data: changed },
  /** What decides an agent's models changed outside a setup run. */
  "agents.modelsChanged": { data: z.object({ agent: agentIdSchema }) },
  /** Where a sign-in is. Only its starter gets it, and only from a server that offers `steps`. */
  "agents.setupStep": { data: setupStep.extend({ run }) },
  "agents.setupOutput": {
    data: z.object({
      run,
      text: bytes(maxSetupOutputBytes),
      link: setupLinkSchema.optional(),
      replace: z.literal(true).optional(),
    }),
  },
};
