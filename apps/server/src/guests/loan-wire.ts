import { entityIdSchema } from "@whaleshark/protocol";
import { z } from "zod";
import { maxTitleLength } from "./own-copy.ts";
import { maxCopyItems, maxItemText, maxStreams } from "./program/wire.ts";
import { lengths } from "./store.ts";

/** What a computer sends first, because a hub of an earlier version answers only to a line. */
export const loansGreeting = `${JSON.stringify({ loans: 1 })}\n`;
/** The most bytes that JSON takes for one character: an escape such as `\u0007`. */
const mostBytesOfCharacter = 6;
/** The most bytes on one line, in both directions: the longest item and 1 KiB for what is around it. */
export const maxLoanLineBytes = mostBytesOfCharacter * maxItemText + 1024;
/** One line holds so many bytes of items, or one longer item. */
export const loanPieceBytes = 64 * 1024;
/** A computer says that it is there this often, and the hub ends a line that is silent for longer. */
export const hereMs = 20_000;
export const silentMs = 60_000;
/** Each side ends a line whose other side leaves something unread for so long. */
export const stalledMs = 60_000;
export const maxWanted = 40;

const loan = z.string().regex(/^[A-Za-z0-9_-]{16}$/);
const title = z.string().max(maxTitleLength * 2);
const place = z.int().min(1).max(0x7fff_ffff);

const itemSchema = z.strictObject({
  n: place,
  kind: z.enum(["person", "answer", "step", "waiting"]),
  text: z.string().max(maxItemText),
  state: z.enum(["live", "done", "failed"]),
  cut: z.literal(true).optional(),
});

const sentSchema = z.discriminatedUnion("is", [
  /** Begins the copy of a loan, once on a line and only after the hub wanted the loan. */
  z.strictObject({
    is: z.literal("copy"),
    loan,
    session: entityIdSchema,
    scope: z.enum(["all", "new"]),
    lasts: z.enum(["hour", "day", "week"]),
    /** How many milliseconds the loan still lasts. */
    left: z.int().min(0).max(lengths.week),
    /** Stays the same while the places of the items do. */
    name: z.string().regex(/^[A-Za-z0-9_-]{12}$/),
    title,
  }),
  /** Every item before `first` is gone from the copy. */
  z.strictObject({
    is: z.literal("items"),
    loan,
    items: z.array(itemSchema).max(maxCopyItems),
    first: place,
  }),
  /** Everything that there was at the start of the copy was sent. */
  z.strictObject({ is: z.literal("copied"), loan }),
  z.strictObject({ is: z.literal("title"), loan, title }),
  /** The hub wanted a loan that ended or never was. */
  z.strictObject({ is: z.literal("over"), loan }),
  z.strictObject({ is: z.literal("here") }),
]);
export type LoanSent = z.output<typeof sentSchema>;

/** Every loan of the computer that a link of the hub uses. One that is not there any more ends. */
const wantSchema = z.strictObject({
  do: z.literal("want"),
  loans: z.array(z.strictObject({ loan, watching: z.int().min(0).max(maxStreams) })).max(maxWanted),
});
export type LoanWant = z.output<typeof wantSchema>;

function read<T>(schema: z.ZodType<T>, line: Uint8Array): T | undefined {
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(line);
    return schema.safeParse(JSON.parse(text)).data;
  } catch {
    return undefined;
  }
}

/** Undefined for a line that is anything else than one message of a computer. */
export const readSent = (line: Uint8Array): LoanSent | undefined => read(sentSchema, line);
/** Undefined for a line that is anything else than one message of the hub. */
export const readWant = (line: Uint8Array): LoanWant | undefined => read(wantSchema, line);
