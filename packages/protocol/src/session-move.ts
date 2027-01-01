import { z } from "zod";
import { entityIdSchema, plainNameSchema } from "./names.ts";
import { maxMachineNameLength, serverIdSchema } from "./server-id.ts";
import { boundedText, safeCount } from "./messages.ts";

export const moveSettingsFeature = "session-move-settings";
export const moveProposalsFeature = "session-move-proposals";
export const moveProposalSchema = z
  .object({
    id: z.uuid(),
    reason: boundedText(500).regex(/\S/u),
    computer: serverIdSchema.optional(),
    state: z.enum(["offered", "accepted"]),
  })
  .refine((value) => value.state === "offered" || !!value.computer);
export type MoveProposal = z.output<typeof moveProposalSchema>;
export const moveHistoryFeature = "session-move-history";
export const sessionMoveFeature = "session-move";
export const maxSessionMoveBytes = 1_000_000_000;
export const sessionMoveTicketMs = 10 * 60 * 1000;
export const maxSessionMoves = 2;
export const moveDestinationRefusals = ["agent", "project", "link", "space", "busy"] as const;
export const moveSourceRefusals = [
  "turn",
  "subagent-running",
  "question",
  "changing",
  "subagent",
  "mission",
  "away",
  "guest",
  "busy",
] as const;

const computer = {
  computer: serverIdSchema,
  name: plainNameSchema(maxMachineNameLength),
};

export const sessionMoveItemSchema = z.object({
  kind: z.literal("session-move"),
  direction: z.enum(["to", "from"]),
  ...computer,
  session: entityIdSchema,
  code: z.boolean(),
});
export type SessionMoveItem = z.output<typeof sessionMoveItemSchema>;

export const moveBytesSchema = safeCount().max(maxSessionMoveBytes);
export const moveMessageSchema = boundedText(1000);
export const sessionMoveSchema = z.discriminatedUnion("step", [
  z
    .object({
      ...computer,
      step: z.enum(["packing", "sending", "unpacking"]),
      bytes: moveBytesSchema,
      total: moveBytesSchema,
    })
    .refine((move) => move.bytes <= move.total),
  z.object({ ...computer, step: z.literal("unknown") }),
  z
    .object({
      ...computer,
      step: z.literal("failed"),
      reason: z.enum([
        ...moveDestinationRefusals,
        ...moveSourceRefusals,
        "ticket",
        "size",
        "stopped",
        "failed",
      ]),
      message: moveMessageSchema,
      bytes: safeCount().optional(),
    })
    .refine((move) => move.reason !== "size" || move.bytes !== undefined),
  z.object({ ...computer, step: z.literal("done"), session: entityIdSchema }),
]);
export type SessionMove = z.output<typeof sessionMoveSchema>;
