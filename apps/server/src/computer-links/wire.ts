import {
  agentIdSchema,
  listedComputerSchema,
  maxAwaySessionLength,
  maxRequestIdLength,
  permissionModeSchema,
  pullRequestSummarySchema,
  sessionStateSchema,
} from "@whaleshark/protocol";
import { z } from "zod";
import { cutString } from "../item-size.ts";

/** The version of what the two computers say. The one that asks names it in its first line. */
export const linkVersion = 3;
/** From this version on, a computer runs the session tools for the other one. */
export const toolsVersion = 2;
/** From this version on, a computer hears when the mode of a session changed that asked it. */
export const modesVersion = 3;
/** The most bytes in one line, in either direction. */
export const maxLinkLineBytes = 256 * 1024;
/** How often the computer that asks says that it is there, and how long the other one waits. */
export const hereMs = 60_000;
export const silentMs = 2.5 * hereMs;

/** The most calls that one computer runs for another at once. */
export const maxAskedAtOnce = 16;
export const maxReportLength = 8000;
/** The most sessions in one word about their modes. */
export const maxClaimsAtOnce = 100;

const callId = z.int().min(1).max(Number.MAX_SAFE_INTEGER);

/** What a computer says about the session that asks. The other one never gives it more than this. */
export const claimSchema = z.object({
  startId: z.uuid().optional(),
  session: z.string().min(1).max(maxAwaySessionLength),
  mode: permissionModeSchema,
  /** Messages between sessions since a person last wrote. */
  hops: z.int().min(0).max(100),
  /** How many sessions started one another before it. */
  depth: z.int().min(0).max(100),
  /** That computer tells it of the turns that it starts in a session of the person. */
  hearsTurns: z.boolean().optional().catch(undefined),
});
export type Claim = z.output<typeof claimSchema>;

const cutText = (max: number) => z.string().transform((text) => cutString(text, max));

/** The turns that the starter caused, apart from those of the person. Earlier versions omit it. */
const starterTurnSchema = z.object({
  runs: z.boolean(),
  /** The open question that an agent may answer. */
  question: z.string().min(1).max(maxRequestIdLength).optional(),
  /** The last one that ended, also when the person started another since. */
  ended: z
    .object({
      turn: z.int().min(0).max(Number.MAX_SAFE_INTEGER),
      state: z.enum(["done", "stopped", "error"]),
      report: cutText(maxReportLength + 1).optional(),
      error: cutText(1000).optional(),
    })
    .optional(),
});

/** Where a session stands that the other computer started. */
export const newsSchema = z.object({
  startId: z.uuid().optional(),
  session: z.string().min(1).max(maxAwaySessionLength),
  /** The session on the other computer that started it. */
  starter: z.string().min(1).max(maxAwaySessionLength),
  state: sessionStateSchema,
  title: cutText(200),
  agent: agentIdSchema,
  mode: permissionModeSchema,
  hops: z.int().min(0).max(100),
  /** When its last turn ended or its last message came, in milliseconds since the epoch. */
  at: z.int().min(0).max(Number.MAX_SAFE_INTEGER),
  request: z
    .object({ id: z.string().min(1).max(maxRequestIdLength), kind: cutText(32) })
    .optional(),
  report: cutText(maxReportLength + 1).optional(),
  error: cutText(1000).optional(),
  starterTurn: starterTurnSchema.optional(),
  /** The main pull request of the session. Absent when that computer can tell of none. */
  pull: pullRequestSummarySchema.pick({ number: true, state: true }).optional().catch(undefined),
});
export type News = z.output<typeof newsSchema>;

export const isSamePull = (one: News["pull"], other: News["pull"]) =>
  one?.number === other?.number && one?.state === other?.state;

const greetingSchema = z.object({ link: z.int().min(1).max(1000) });
const askedSchema = z.discriminatedUnion("do", [
  z.object({ do: z.literal("here") }),
  /** Its person ended the link there. */
  z.object({ do: z.literal("end") }),
  z.object({
    do: z.literal("ask"),
    id: callId,
    tool: z.string().max(64),
    claim: z.unknown(),
    input: z.unknown(),
  }),
  z.object({ do: z.literal("cancel"), id: callId }),
  /** Where sessions stand now that asked before. */
  z.object({ do: z.literal("modes"), claims: z.array(z.unknown()).max(maxClaimsAtOnce) }),
]);
const saidSchema = z.discriminatedUnion("is", [
  z.object({
    is: z.literal("open"),
    moves: z.literal(true).optional(),
    link: z.int().min(1).max(1000),
  }),
  z.object({ is: z.literal("here"), moves: z.literal(true).optional() }),
  /** Its person ended the link here. */
  z.object({ is: z.literal("ended") }),
  /** Where it can be reached now. */
  z.object({ is: z.literal("at"), addresses: listedComputerSchema.shape.addresses }),
  z.object({ is: z.literal("answer"), id: callId, text: z.string() }),
  z.object({ is: z.literal("refusal"), id: callId, error: cutText(1000) }),
  z.object({ is: z.literal("news"), news: newsSchema }),
  /** It told of every session that the other computer started. */
  z.object({ is: z.literal("told"), count: z.int().min(0).max(100_000) }),
]);
export type Asked = z.output<typeof askedSchema>;
export type Said = z.output<typeof saidSchema>;

function read<T>(line: Uint8Array, schema: z.ZodType<T>): T | undefined {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(line);
    return schema.safeParse(JSON.parse(text)).data;
  } catch {
    return undefined;
  }
}

export const readGreeting = (line: Uint8Array) => read(line, greetingSchema)?.link;
export const readAsked = (line: Uint8Array): Asked | undefined => read(line, askedSchema);
export const readSaid = (line: Uint8Array): Said | undefined => read(line, saidSchema);
export const written = (message: Asked | Said | { link: number }) => `${JSON.stringify(message)}\n`;
