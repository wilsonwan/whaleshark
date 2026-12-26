import { z } from "zod";

/** What the server takes in one message. */
export const maxWayAnswerBytes = 8 * 1024;

export type OutsideAudience = "network" | "anyone";

export type WayOrder = { hooks?: true } &
  /** Tries everything in the cage that must be refused. `home` is a folder outside of it that holds a file `secret`. */
  (
    | { kind: "prove"; home: string }
    /** Connects the device that was signed in before, and does nothing without one. */
    | { kind: "resume" }
    | { kind: "sign-in" }
    /** Takes the device out of the network, forgets its key and ends the program. */
    | { kind: "sign-out" }
    /** `name` is the public name that a person agreed to. What is said about it repeats `n`. */
    | { kind: "open"; n: number; to: OutsideAudience; name: string }
    | { kind: "shut" }
    | { kind: "look"; n: number }
    /** Sends `ask`, in base64, to the public name as a guest would. */
    | { kind: "visit"; n: number; ask: string }
    | { kind: "ping"; n: number }
    | { kind: "close"; connection: number }
    | { kind: "sent"; connection: number; bytes: number }
  );

/** Every try of the program in its cage, and the one error that shows that the cage refused it. */
export const wayRefusals = {
  read: "EACCES",
  list: "EACCES",
  write: "EACCES",
  run: "EPERM",
  connect: "EPERM",
  listen: "EACCES",
  reach: "EACCES",
  fast: "EPERM",
  protocol: "EPERM",
  signal: "EPERM",
} as const;
type WayTry = keyof typeof wayRefusals;
export type WayProof = Record<WayTry, string>;

export const unprovenTries = (proof: WayProof): string[] =>
  Object.entries(wayRefusals)
    .filter(([name, refusal]) => proof[name as WayTry] !== refusal)
    .map(([name]) => name);

const count = z.int().min(0).max(Number.MAX_SAFE_INTEGER);
const connection = z
  .int()
  .min(1)
  .max(2 ** 32 - 1);
const number = z
  .int()
  .min(0)
  .max(2 ** 32 - 1);
const port = z.int().min(0).max(65_535);
const code = z.string().regex(/^[A-Za-z]{1,32}$/);
const version = z.string().regex(/^[\x21-\x7e]{1,64}$/);
const name = z
  .string()
  .max(253)
  .regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.){2,}[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/);
/** The only pages that a person is ever sent to. */
const link = z
  .string()
  .max(300)
  .regex(/^https:\/\/login\.tailscale\.com\/[\x21-\x7e]*$/);
const whyShut = z.enum([
  "asked",
  "not-ready",
  "signed-out",
  "name",
  "https",
  "funnel",
  "port",
  "old",
  "serves",
  "failed",
]);
export type WhyShut = z.output<typeof whyShut>;
const whyNot = z.enum(["rule", "folder", "taken", "cage", "tailscale", "stuck", "names"]);
export type WhyNot = z.output<typeof whyNot>;

/** Everything the program may say, each with exactly these fields. */
export const wayAnswerSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("ready"),
    pid: z
      .int()
      .min(2)
      .max(2 ** 31 - 1),
    version,
    tailscale: version,
    /** When it was built, in milliseconds since 1970. */
    built: count,
    landlock: count,
    /** Whether its folder holds a device. */
    device: z.boolean(),
    /** Whether the folder came from elsewhere, so that its device was forgotten. */
    moved: z.boolean(),
  }),
  z.strictObject({
    kind: z.literal("proof"),
    proof: z.strictObject({
      read: code,
      list: code,
      write: code,
      run: code,
      connect: code,
      listen: code,
      reach: code,
      fast: code,
      protocol: code,
      signal: code,
    }),
  }),
  z.strictObject({
    kind: z.literal("state"),
    state: z.enum(["signed-out", "sign-in", "approval", "starting", "running"]),
    name: name.optional(),
    link: link.optional(),
    online: z.boolean(),
    https: z.boolean(),
    funnel: z.boolean(),
    /** When the device has to be signed in anew, or 0. */
    until: count,
  }),
  /** It asks for the certificate, after so many tries that failed. */
  z.strictObject({
    kind: z.literal("certificate"),
    hooks: z.literal(true).optional(),
    failed: count,
  }),
  z.strictObject({
    kind: z.literal("opened"),
    hooks: z.literal(true).optional(),
    n: number,
    to: z.enum(["network", "anyone"]),
    name,
    port: port.min(1),
  }),
  z.strictObject({
    kind: z.literal("shut"),
    hooks: z.literal(true).optional(),
    n: number,
    why: whyShut,
    link: link.optional(),
  }),
  /** A better page than the one that came with `shut`. */
  z.strictObject({ kind: z.literal("page"), hooks: z.literal(true).optional(), n: number, link }),
  z.strictObject({
    kind: z.literal("serves"),
    hooks: z.literal(true).optional(),
    n: number,
    to: z.enum(["", "network", "anyone"]),
    port,
    /** Whether the device serves this one port to these people, and nothing else. */
    exact: z.boolean(),
  }),
  z.strictObject({
    kind: z.literal("visited"),
    hooks: z.literal(true).optional(),
    n: number,
    got: z
      .base64()
      .max(6 * 1024)
      .optional(),
    problem: z.enum(["shut", "unreachable", "certificate", "unanswered"]).optional(),
  }),
  z.strictObject({
    kind: z.literal("connection"),
    hooks: z.literal(true).optional(),
    connection,
    address: z.union([z.ipv4(), z.ipv6()]),
    /** Whether the program itself is the visitor. */
    own: z.boolean(),
  }),
  z.strictObject({ kind: z.literal("close"), connection }),
  z.strictObject({
    kind: z.literal("sent"),
    connection,
    bytes: z
      .int()
      .min(1)
      .max(128 * 1024),
  }),
  z.strictObject({ kind: z.literal("signed-out"), told: z.boolean() }),
  z.strictObject({ kind: z.literal("pong"), n: number }),
  z.strictObject({ kind: z.literal("cannot"), why: whyNot }),
]);
export type WayAnswer = z.output<typeof wayAnswerSchema>;
