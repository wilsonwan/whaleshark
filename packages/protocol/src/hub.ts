import { z } from "zod";
import { hubDeviceListSchema, deviceReportSchema, hubDeviceMethods } from "./hub-devices.ts";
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
import {
  maxMcpSwitches,
  maxMcpServers,
  mcpDefinitionSchema,
  mcpIdSchema,
  mcpInputSchema,
  mcpServerSchema,
} from "./mcp.ts";
import { boundedText, safeCount } from "./messages.ts";
import {
  maxNoticeTitleLength,
  namesOne,
  noticeAbout,
  noticeSubjectIssue,
  notificationSchema,
} from "./notifications.ts";
import { phonePublicKeySchema } from "./phones.ts";

/** A server that announces it can be the hub or hand its notices to one, with the `hub.*` methods. */
export const hubFeature = "hub";
/** A server that announces it can use the MCP servers of its hub, and offer its own as the hub. */
export const hubMcpFeature = "hub-mcp";
export const hubMcpMovesFeature = "hub-mcp-moves";
/** A server that announces it can be reached through its hub, and as the hub leads devices to others. */
export const hubReachFeature = "hub-reach";

/** Agents see a server that runs on the hub under its name with this in front. */
export const hubMcpPrefix = "hub-";
/** The most characters in the name of an MCP server on the hub, so that the prefix fits too. */
export const maxHubMcpName = 28;

/** The most computers that join a hub. */
export const maxHubMembers = 32;
export const maxHubWaitMs = 10 * 60 * 1000;
/** What a hub keeps of one computer: its newest notices, and no more than these bytes of them. */
export const maxHubNotices = 100;
export const maxHubNoticeBytes = 128 * 1024;
/** The most notices in one `hub.take`. */
export const maxHubBatch = 50;
/** How long a computer and the hub keep a notice that was not handed on. */
export const hubNoticeLifetimeMs = 24 * 60 * 60_000;
export const maxHubTitleLength = maxNoticeTitleLength;

const { id, cause, request, at, by } = notificationSchema.shape;
const about = { id, ...noticeAbout };

/** A notification with the words to show it by, for a device that is not connected to its computer. */
const standingNoticeSchema = z.object({
  ...about,
  cause,
  request,
  at,
  by,
  /** The title of the session or of the notice itself, or the name of the automation. */
  title: plainNameSchema(maxHubTitleLength).optional(),
  project: plainNameSchema(maxProjectNameLength).optional(),
  text: plainNameSchema(maxSessionLineLength).optional(),
});

/** Nothing is left to say about it. `id` is of its last notice. */
const endedNoticeSchema = z.object({ ...about, ended: z.literal(true) });

export const hubNoticeSchema = z
  .union([endedNoticeSchema, standingNoticeSchema])
  .refine((notice) => "ended" in notice || notice.cause !== "needs-you" || notice.request, {
    path: ["request"],
    message: "expected a request for needs-you",
  })
  .refine(namesOne, noticeSubjectIssue);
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

/** The computers that may use a server, or null for every one that joined. */
const allowedSchema = z
  .array(serverIdSchema)
  .max(maxHubMembers)
  .refine((ids) => new Set(ids).size === ids.length)
  .nullable();

const sharedMcpSchema = z.object({
  /** The id of the MCP server in the list of the hub. */
  server: mcpIdSchema,
  computers: allowedSchema,
  /** When each computer last called a tool of it. The hub itself is one of them. */
  uses: z.array(z.object({ computer: serverIdSchema, at: safeCount() })).max(maxHubMembers + 1),
});
export type SharedMcp = z.output<typeof sharedMcpSchema>;

const outSchema = z
  .object({
    server: mcpIdSchema,
    /** A computer leaves a server out for all, for one project or for one agent. */
    scope: z.enum(["computer", "project", "agent"]),
    /** The id of the project or the agent. */
    id: mcpIdSchema.optional(),
  })
  .refine(({ scope, id }) => (scope === "computer") === (id === undefined), {
    path: ["id"],
    message: "expected the id of a folder or an agent, and none for the computer",
  });

const mcpHereSchema = z.object({
  /** `new` until it asked the hub, `open`, or why it cannot use the servers. An open word. */
  state: z.string().regex(/^[a-z-]{1,32}$/),
  message: boundedText(1000).optional(),
  /** What this computer may use, as the hub last said. */
  servers: z
    .array(
      z.object({
        id: mcpIdSchema,
        name: mcpServerSchema.shape.name,
        /** As in the list of the hub. An open word. */
        status: z.string().regex(/^[a-z-]{1,32}$/),
        /** A server of this computer has or had the name that agents would see. */
        taken: z.literal(true).optional(),
      }),
    )
    .max(maxMcpServers),
  out: z.array(outSchema).max(maxMcpSwitches),
  /**
   * Servers of this computer's own list that a person moved to the hub, with the id there. Once
   * `done`, the one there works and the own one was switched off.
   */
  moved: z
    .array(z.object({ server: mcpIdSchema, to: mcpIdSchema, done: z.boolean() }))
    .max(maxMcpServers),
  /** Originals still off after their replacements left the hub list. */
  suppressed: z.array(mcpIdSchema).max(maxMcpServers).optional(),
  /** Pending moves cancelled by edits on this computer. */
  review: z.array(mcpIdSchema).max(maxMcpServers).optional(),
});

const reachSchema = z.object({
  on: z.boolean(),
  /** The computers that devices can reach through this hub now. */
  computers: z.array(serverIdSchema).max(maxHubMembers),
});

const reachHereSchema = z.object({
  /** Whether a person lets devices reach this computer through the hub. */
  on: z.boolean(),
  /** `off`, `new` until it asked the hub, `open`, or why devices cannot reach it. An open word. */
  state: z.string().regex(/^[a-z-]{1,32}$/),
  message: boundedText(1000).optional(),
});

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
  /** The MCP servers that run on the hub for the other computers, while this one is the hub. */
  mcp: z.array(sharedMcpSchema).max(maxMcpServers).optional(),
  /**
   * MCP servers that ran here for the other computers while this computer was the hub. They are
   * its own now, until a person puts them on the hub again or dismisses this with `hub.mcpKeep`.
   */
  mcpBefore: z.array(mcpIdSchema).max(maxMcpServers).optional(),
  /** The MCP servers of the hub on this computer, while another one is the hub. */
  mcpHere: mcpHereSchema.optional(),
  /** How devices reach the computers that joined, while this one is the hub. */
  reach: reachSchema.optional(),
  /** Whether devices reach this computer through the hub, while another one is the hub. */
  reachHere: reachHereSchema.optional(),
  /** Computers a person removed. They join again only when a person adds them. */
  removed: z.array(removedSchema),
});
export type HubState = z.output<typeof hubStateSchema>;

const addresses = listedComputerSchema.shape.addresses;

/** A server answers these when it announces the `hub` feature. */
export const hubMethods = {
  ...hubDeviceMethods,
  /** Gives the state, and starts sending each change as `hub.changed`. */
  "hub.subscribe": { params: z.object({}), result: hubStateSchema },
  /** Asks a computer for the public half of its key for the chosen hub. It makes one if need be. */
  "hub.key": {
    params: z.object({ hub: serverIdSchema }),
    result: z.object({ key: phonePublicKeySchema }),
  },
  /**
   * Asks the hub to take notices from a computer, by its key. A computer that a person removed is
   * refused as `removed` unless a person adds it `again`. With `waitMs` a failure passes by itself,
   * and the app asks again after that time.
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
      z.object({
        state: z.literal("failed"),
        ...problem,
        message: boundedText(1000),
        waitMs: z.int().min(1000).max(maxHubWaitMs).optional(),
      }),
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
   * Adds an MCP server that runs on the hub, for the other computers too. With `moved` it comes
   * from the list of another computer, and an address that means that computer itself is refused.
   */
  "hub.mcpAdd": {
    params: mcpInputSchema.extend({
      computers: allowedSchema,
      moved: z.boolean().optional(),
      by,
    }),
    result: z.object({ server: mcpServerSchema }),
  },
  /** Lets the other computers use a server of the hub's own list, or changes which ones may. */
  "hub.mcpShare": {
    params: z.object({ server: mcpIdSchema, computers: allowedSchema, by }),
    result: z.object({}),
  },
  /** Leaves a server of the hub out on this computer, or takes it in again. */
  "hub.mcpLeaveOut": {
    params: outSchema.safeExtend({ out: z.boolean() }),
    result: z.object({}),
  },
  /**
   * Tells a computer that a server `to` on the hub takes the place of one of its own. The computer
   * switches its own one off once the one on the hub gave it its tools. Null takes this back.
   */
  "hub.mcpMove": {
    params: z.object({
      server: mcpIdSchema,
      to: mcpIdSchema.nullable(),
      ifUnchanged: mcpDefinitionSchema.optional(),
    }),
    result: z.object({}),
  },
  /** Makes a server the hub's own again. */
  "hub.mcpKeep": { params: z.object({ server: mcpIdSchema }), result: z.object({}) },
  /**
   * Lets devices reach computers through the chosen hub, or ends that. On the hub this is for every
   * computer, and on another computer for that one. Both have to be on.
   */
  "hub.reach": {
    params: z.object({ hub: serverIdSchema, on: z.boolean() }),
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
      devices: deviceReportSchema.optional(),
    }),
    result: z.object({
      state: z.enum(["taken", "gone"]),
      devices: hubDeviceListSchema.optional(),
      /** Where the hub can be reached now, unless it does not know. */
      addresses: addresses.optional(),
    }),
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
