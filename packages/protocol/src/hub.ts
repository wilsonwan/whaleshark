import { z } from "zod";
import {
  listedComputerSchema,
  listedUserSchema,
  maxComputerAddresses,
  pinnedKeysSchema,
  plainNameSchema,
} from "./computers.ts";
import {
  epochSchema,
  maxMachineNameLength,
  maxProjectNameLength,
  maxSessionLineLength,
  serverIdSchema,
} from "./directory.ts";
import { boundedText, safeCount } from "./messages.ts";
import { notificationSchema } from "./notifications.ts";
import { phonePublicKeySchema } from "./phones.ts";

/** A server that announces it can be the hub or hand its notices to one, with the `hub.*` methods. */
export const hubFeature = "hub";

/** The most computers that join a hub. */
export const maxHubMembers = 32;
/** What a hub keeps of one computer: its newest notices, and no more than these bytes of them. */
export const maxHubNotices = 100;
export const maxHubNoticeBytes = 128 * 1024;
/** The most notices in one `hub.take`. */
export const maxHubBatch = 50;
/** How long a computer and the hub keep a notice that was not handed on. */
export const hubNoticeLifetimeMs = 24 * 60 * 60_000;
export const maxHubTitleLength = 200;

const { id, session, schedule, cause, request, at } = notificationSchema.shape;
const about = { id, session, schedule };

/** A notification with the words to show it by, for a device that is not connected to its computer. */
const standingNoticeSchema = z.object({
  ...about,
  cause,
  request,
  at,
  /** The title of the session or the name of the automation. Absent when it has none. */
  title: plainNameSchema(maxHubTitleLength).optional(),
  project: plainNameSchema(maxProjectNameLength).optional(),
  text: plainNameSchema(maxSessionLineLength).optional(),
});

/** Nothing is left to say about this session or automation. `id` is of its last notice. */
const endedNoticeSchema = z.object({ ...about, ended: z.literal(true) });

export const hubNoticeSchema = z
  .union([endedNoticeSchema, standingNoticeSchema])
  .refine((notice) => "ended" in notice || notice.cause !== "needs-you" || notice.request, {
    path: ["request"],
    message: "expected a request for needs-you",
  })
  .refine((notice) => (notice.session === undefined) !== (notice.schedule === undefined), {
    path: ["session"],
    message: "expected either a session or a schedule",
  });
export type HubNotice = z.output<typeof hubNoticeSchema>;

const keptNoticeSchema = z.object({
  /** Grows with each notice the hub takes. */
  seq: safeCount(),
  /** The computer the notice came from, by the key it was handed over with. */
  computer: serverIdSchema,
  notice: hubNoticeSchema,
});
export type KeptHubNotice = z.output<typeof keptNoticeSchema>;

/** Present while something is in the way, in words for a person. */
const problem = {
  message: boundedText(1000).optional(),
  /** A command for the person to run on that computer. */
  command: boundedText(500).optional(),
};

const linkSchema = z.object({
  /** The computer's own key for this hub. Absent until an app asked for one. */
  key: phonePublicKeySchema.optional(),
  /** `new` until it tried to reach the hub, then `reached`, `refused` or `failed`. An open word. */
  state: z.string().regex(/^[a-z-]{1,32}$/),
  /** When it last tried. */
  at: safeCount().optional(),
  ...problem,
});
export type HubLink = z.output<typeof linkSchema>;

const memberSchema = z.object({
  computer: serverIdSchema,
  name: plainNameSchema(maxMachineNameLength),
  key: phonePublicKeySchema,
  addedAt: safeCount(),
  /** When it last reached the hub, or null. */
  lastAt: safeCount().nullable(),
});
export type HubMember = z.output<typeof memberSchema>;

const removedSchema = memberSchema.pick({ computer: true, name: true });

const hubStateSchema = z.object({
  /** The chosen hub as this server knows it, from the setting `hub.computer`. */
  hub: serverIdSchema.nullable(),
  /** `on` for a computer that likely stays on and `sleeps` for one that does not. An open word. */
  stays: z
    .string()
    .regex(/^[a-z-]{1,32}$/)
    .optional(),
  /** Why no other computer could join this one as its hub, in one line for a person. */
  closed: plainNameSchema(300).optional(),
  /** How this computer hands its notices over, while another one is the hub. */
  link: linkSchema.optional(),
  /** The computers that joined, while this one is the hub. */
  members: z.array(memberSchema).max(maxHubMembers).optional(),
  /** What this computer could not clean up after it stopped being the hub, for a person. */
  problem: problem.message,
  /** Computers a person removed. They join again only when a person adds them. */
  removed: z.array(removedSchema),
});
export type HubState = z.output<typeof hubStateSchema>;

const addresses = listedComputerSchema.shape.addresses;

/** A server answers these when it announces the `hub` feature. */
export const hubMethods = {
  /** Gives the state, and starts sending each change as `hub.changed`. */
  "hub.subscribe": { params: z.object({}), result: hubStateSchema },
  /** Asks a computer for the public half of its key for the chosen hub. It makes one if need be. */
  "hub.key": {
    params: z.object({ hub: serverIdSchema }),
    result: z.object({ key: phonePublicKeySchema }),
  },
  /**
   * Asks the hub to take notices from a computer, by its key. A computer that a person removed is
   * refused as `removed` unless a person adds it `again`.
   */
  "hub.admit": {
    params: z.object({
      computer: serverIdSchema,
      name: plainNameSchema(maxMachineNameLength),
      key: phonePublicKeySchema,
      again: z.boolean().optional(),
    }),
    result: z.discriminatedUnion("state", [
      z.object({ state: z.literal("admitted"), user: listedUserSchema, addresses }),
      z.object({ state: z.literal("removed") }),
      z.object({ state: z.literal("failed"), ...problem, message: boundedText(1000) }),
    ]),
  },
  /**
   * Tells a computer how to reach the hub. `hostKeys` are the ones that the client itself verified
   * and pinned for the hub, never ones it was told.
   */
  "hub.join": {
    params: z.object({
      hub: serverIdSchema,
      user: listedUserSchema,
      addresses: addresses.min(1).max(maxComputerAddresses),
      hostKeys: pinnedKeysSchema,
    }),
    result: z.object({}),
  },
  /** Tells the hub to take nothing more from a computer, also one that has not joined. */
  "hub.remove": {
    params: z.object({ computer: serverIdSchema, name: plainNameSchema(maxMachineNameLength) }),
    result: z.object({}),
  },
  /**
   * Sent by the program that a computer's key runs on the hub. `member` is from the line of that
   * key. A notice the hub cannot read is left out.
   */
  "hub.take": {
    params: z.object({
      member: z.string().regex(/^[0-9a-f]{32}$/),
      notices: z.array(z.unknown()).max(maxHubBatch),
    }),
    result: z.object({ state: z.enum(["taken", "gone"]) }),
  },
  /**
   * Gives the notices after a position, or all in another `epoch`, and starts sending later ones as
   * `hub.notices`. They come in the order of their `seq`.
   */
  "hub.follow": {
    params: z.object({ after: z.object({ epoch: epochSchema, seq: safeCount() }).optional() }),
    result: z.object({ epoch: epochSchema, seq: safeCount(), notices: z.array(keptNoticeSchema) }),
  },
};

export const hubEvents = {
  "hub.changed": { data: hubStateSchema },
  "hub.notices": { data: z.object({ epoch: epochSchema, notices: z.array(keptNoticeSchema) }) },
  /** The server is no longer the hub, and sends this connection no more notices. */
  "hub.gone": { data: z.object({}) },
};
