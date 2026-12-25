import { z } from "zod";
import {
  listedComputerSchema,
  listedUserSchema,
  maxComputerAddresses,
  pinnedKeysSchema,
  plainNameSchema,
} from "./computers.ts";
import { agentIdSchema } from "./agent-identity.ts";
import { entityIdSchema, maxMachineNameLength, serverIdSchema } from "./directory.ts";
import { maxHubMembers, maxHubWaitMs } from "./hub.ts";
import { boundedText, safeCount } from "./messages.ts";
import { permissionModeSchema } from "./permissions.ts";
import { phonePublicKeySchema } from "./phones.ts";

/** A server that announces it can let its agents use other computers of the hub, or take their work. */
export const computerLinksFeature = "computer-links";

const name = plainNameSchema(maxMachineNameLength);

/** How gladly a computer takes work that nobody gave it by name. */
export const shareTurns = ["prefer", "normal", "less", "never"] as const;
export type ShareTurn = (typeof shareTurns)[number];
export const maxAgentsAtOnce = 100;
const agentsAtOnce = z.int().min(1).max(maxAgentsAtOnce);
const peer = {
  computer: serverIdSchema,
  name,
  /** The public half of the key that the computer whose agents ask made for this link alone. */
  key: phonePublicKeySchema,
};

const linkStateSchema = z.object({
  /** The chosen hub. Without one there are no links. */
  hub: serverIdSchema.nullable(),
  /** Whether the agents of this computer may use others. */
  uses: z.boolean(),
  /** Whether this computer takes work from others. */
  takes: z.boolean(),
  /** The highest permission mode for the work of others here. Absent while theirs counts. */
  most: permissionModeSchema.optional(),
  /**
   * Whether the server here may choose the computer for new work by itself. Absent from a server
   * that cannot choose, as are the two below.
   */
  shares: z.boolean().optional(),
  /** Its turn when a server chooses. One that this version does not know is read as `normal`. */
  turn: z.enum(shareTurns).catch("normal").optional(),
  /** How many agents may work here at once before a server chooses another computer. */
  atOnce: z.object({ chosen: agentsAtOnce.optional(), bySize: agentsAtOnce }).optional(),
  /** Why this computer can take no work, in one line for a person. */
  closed: plainNameSchema(300).optional(),
  /** The computers that the agents of this one may use. */
  to: z
    .array(
      z.object({
        ...peer,
        /** `new` until it was tried, `open`, or why it cannot be reached now. An open word. */
        state: z.string().regex(/^[a-z-]{1,32}$/),
        message: boundedText(1000).optional(),
      }),
    )
    .max(maxHubMembers),
  /** The computers whose agents may use this one, and when each was last here. */
  from: z.array(z.object({ ...peer, lastAt: safeCount().nullable() })).max(maxHubMembers),
  /** Computers that a person switched off while one of the two was away. No app links them again. */
  out: z.array(serverIdSchema).max(maxHubMembers),
  /** What this computer could not clean up, for a person. */
  problem: boundedText(1000).optional(),
});
export type ComputerLinks = z.output<typeof linkStateSchema>;

/**
 * A server answers these when it announces the `computer-links` feature. Each computer keeps its
 * own two switches, because a setting that all computers share also passes through the hub.
 */
export const computerLinksMethods = {
  /** Gives the state, and starts sending each change as `computerLinks.changed`. */
  "computerLinks.subscribe": { params: z.object({}), result: linkStateSchema },
  /** A person pressed a switch. Switching one off ends its links at once. */
  "computerLinks.switch": {
    params: z.object({
      hub: serverIdSchema,
      uses: z.boolean().optional(),
      takes: z.boolean().optional(),
      /** Null when the mode of the other computer's agent counts again. */
      most: permissionModeSchema.nullable().optional(),
      shares: z.boolean().optional(),
      turn: z.enum(shareTurns).optional(),
      /** Null when the size of the computer counts again. */
      atOnce: agentsAtOnce.nullable().optional(),
    }),
    result: z.object({}),
  },
  /** Asks the computer whose agents ask for the public half of its key for another one. */
  "computerLinks.key": {
    params: z.object({ hub: serverIdSchema, computer: serverIdSchema }),
    result: z.object({ key: phonePublicKeySchema }),
  },
  /**
   * Lets a computer in that has this key, to ask for work and for nothing else. With `waitMs` a
   * failure passes by itself, and the app asks again after that time.
   */
  "computerLinks.admit": {
    params: z.object({ hub: serverIdSchema, ...peer }),
    result: z.discriminatedUnion("state", [
      z.object({
        state: z.literal("admitted"),
        user: listedUserSchema,
        /** Empty when only the hub leads there. */
        addresses: listedComputerSchema.shape.addresses,
      }),
      z.object({
        state: z.literal("failed"),
        message: boundedText(1000),
        command: boundedText(500).optional(),
        waitMs: z.int().min(1000).max(maxHubWaitMs).optional(),
      }),
    ]),
  },
  /**
   * Tells a computer how to reach one that let it in. `hostKeys` are the ones that the client
   * itself verified and pinned for it, never ones it was told.
   */
  "computerLinks.join": {
    params: z.object({
      hub: serverIdSchema,
      computer: serverIdSchema,
      name,
      user: listedUserSchema,
      addresses: listedComputerSchema.shape.addresses.max(maxComputerAddresses),
      hostKeys: pinnedKeysSchema,
    }),
    result: z.object({}),
  },
  /**
   * Ends the links with a computer in both directions. With `out` no app can link the two again
   * before a person switches that computer on, which `computerLinks.allow` says.
   */
  "computerLinks.end": {
    params: z.object({ computer: serverIdSchema, out: z.boolean().optional() }),
    result: z.object({}),
  },
  /**
   * Chooses the computer with the most room for a new session of a person, on a server that shares
   * the work. It answers within a few seconds: `waiting` when all are full, and a call with the same
   * ticket then keeps the place in line.
   */
  "computerLinks.choose": {
    params: z.object({
      hub: serverIdSchema,
      ticket: z.string().regex(/^[A-Za-z0-9-]{8,64}$/),
      /** A project of this server, which the others know by what it has in common. */
      project: entityIdSchema,
      agent: agentIdSchema,
      /** Where the client can start it. Others are left out. */
      among: z
        .array(serverIdSchema)
        .min(1)
        .max(maxHubMembers + 1),
    }),
    result: z.discriminatedUnion("state", [
      z.object({ state: z.literal("chosen"), computer: serverIdSchema }),
      z.object({ state: z.literal("waiting"), place: z.int().min(1).max(1000) }),
      z.object({ state: z.literal("none"), message: boundedText(2000) }),
    ]),
  },
  "computerLinks.allow": { params: z.object({ computer: serverIdSchema }), result: z.object({}) },
};

export const computerLinksEvents = { "computerLinks.changed": { data: linkStateSchema } };
