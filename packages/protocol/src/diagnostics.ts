import { z } from "zod";
import { safeCount } from "./messages.ts";

export const diagnosticsFeature = "diagnostics";

/**
 * `day`: this hour and the 23 before it. `week`: today and the six days before it. `update`: since
 * the server got its last new version.
 */
export const reportRanges = ["day", "week", "update"] as const;
export type ReportRange = (typeof reportRanges)[number];

/**
 * Where the time of a turn went. `agent`: the agent itself. `tests`: tests it ran. `tools`: its
 * other tools. `first`: until its first word. `person`: it waited for a person.
 */
export const turnParts = ["agent", "tests", "tools", "first", "person"] as const;
export type TurnPart = (typeof turnParts)[number];

const binsPerDoubling = 8;

/** The number of the bin a length is counted in, so that counts of several computers can be added. */
export const lengthBin = (ms: number): number =>
  Math.round(Math.log2(Math.max(ms, 1)) * binsPerDoubling);

/** The length in the middle of a bin, in milliseconds. */
export const binLength = (bin: number): number => 2 ** (bin / binsPerDoubling);

/** Such as `120 ms`, `3.2 s`, `4 min 10 s` and `2 h 5 min`. */
export function took(ms: number): string {
  if (ms < 1) return ms === 0 ? "0 ms" : "under 1 ms";
  if (ms < 999.5) return `${Math.round(ms)} ms`;
  if (ms < 9950) return `${(ms / 1000).toFixed(1)} s`;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return seconds % 60 ? `${minutes} min ${seconds % 60} s` : `${minutes} min`;
  const rest = Math.round(seconds / 60) % 60;
  const hours = Math.floor(Math.round(seconds / 60) / 60);
  return rest ? `${hours} h ${rest} min` : `${hours} h`;
}

const milliseconds = z.number().min(0);
const time = safeCount();

/** Milliseconds. A part that is left out took none. */
const partTimesSchema = z.object({
  agent: milliseconds.optional(),
  tests: milliseconds.optional(),
  tools: milliseconds.optional(),
  first: milliseconds.optional(),
  person: milliseconds.optional(),
});
export type PartTimes = z.infer<typeof partTimesSchema>;

const findingSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("failed"),
    /** Such as "Git push failed 6 times". */
    title: z.string(),
    /** `new`: never in the days before. `more`: much more often. `server`: always worth a look. */
    why: z.enum(["new", "more", "server"]),
    count: safeCount(),
    /** How often it failed so in the 7 days before. */
    before: safeCount(),
    first: time,
    last: time,
    /** Such as "The disk is full", where one cause is known. */
    cause: z.string().optional(),
    ask: z.string(),
  }),
  z.object({
    kind: z.literal("slower"),
    /** Such as "Starting a session takes 2.6 times as long". */
    title: z.string(),
    /** `usual`: what half of the times did not pass. `slow_end`: what 19 of 20 did not pass. */
    part: z.enum(["usual", "slow_end"]),
    now: milliseconds,
    before: milliseconds,
    /** When it became so, where the record tells. */
    since: time.optional(),
    ask: z.string(),
  }),
]);
export type Finding = z.infer<typeof findingSchema>;

/** By `lengthBin`. A count need not be whole. */
const binsSchema = z.array(z.tuple([z.int(), z.number().positive()]));

const thingSchema = z.object({
  /** The same on every computer. */
  key: z.string(),
  /** Such as "First word of Codex". */
  name: z.string(),
  count: z.number().positive(),
  /** Half of the times were shorter. */
  usual: milliseconds,
  /** 19 of 20 times were shorter. */
  slow: milliseconds,
  bins: binsSchema,
  /** The usual time and the count in each column, or null for a column without one. */
  line: z.array(z.object({ ms: milliseconds, count: z.number().positive() }).nullable()),
  /** The 7 days before. Left out when that was too little to compare with. */
  before: z.object({ usual: milliseconds, bins: binsSchema }).optional(),
  /** Set when it is among the findings: what became slower, and how many times as long it takes. */
  slower: z.object({ name: z.string(), times: z.number().positive() }).optional(),
});
export type Thing = z.infer<typeof thingSchema>;

const turnSchema = z.object({
  /** The id of its session. */
  session: z.string(),
  start: time,
  /** Without the time the computer slept. `parts` add up to it, and so do the `ms` of `steps`. */
  ms: milliseconds,
  running: z.boolean(),
  parts: partTimesSchema,
  steps: z.array(
    z.object({
      part: z.enum(turnParts),
      /** Such as "Tests" or "Reading files". */
      name: z.string(),
      ms: milliseconds,
      /** From and to, in milliseconds from the start of the turn. Close ones are one. */
      bars: z.array(z.tuple([milliseconds, milliseconds])),
    }),
  ),
});
export type LongTurn = z.infer<typeof turnSchema>;

const reportSchema = z.object({
  from: time,
  to: time,
  /** The oldest that the record tells of. Left out when it is empty. */
  recordFrom: time.optional(),
  /** Whether the record tells enough of the days before to say what is new or slower. */
  compared: z.boolean(),
  /** The worst first. */
  findings: z.array(findingSchema),
  /** One for each hour of `day`, else one for each day of the person. `start` is its beginning. */
  columns: z.array(z.object({ start: time, parts: partTimesSchema })),
  things: z.array(thingSchema),
  /** The longest first. */
  turns: z.array(turnSchema),
});
export type DiagnosticsReport = z.infer<typeof reportSchema>;

export const diagnosticsMethods = {
  /** What was slow or failed on this computer, and where the time went. */
  "record.report": {
    params: z.object({
      range: z.enum(reportRanges),
      /** The person's time zone, such as "Europe/Lisbon". Days and hours begin by it. */
      zone: z.string().min(1).max(64),
    }),
    result: reportSchema,
  },
};
