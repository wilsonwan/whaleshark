import { z } from "zod";
import { agentIdSchema, entityIdSchema, serverIdSchema } from "./directory.ts";
import { permissionModeSchema } from "./permissions.ts";
import { safeCount } from "./messages.ts";
import {
  moveBytesSchema,
  moveDestinationRefusals,
  moveSourceRefusals,
  moveMessageSchema,
} from "./session-move.ts";
import { modelChoiceSchema, oneSessionSchema } from "./sessions.ts";

const choice = modelChoiceSchema.safeExtend({ agent: agentIdSchema, mode: permissionModeSchema });
const children = z
  .array(choice.safeExtend({ id: entityIdSchema }))
  .max(2000)
  .optional();
const ticket = z.string().regex(/^[0-9a-f]{64}$/);
const route = oneSessionSchema.extend({ computer: serverIdSchema, code: z.boolean() });
const control = { params: oneSessionSchema, result: z.object({}) };

export const sessionMoveMethods = {
  "sessions.inspectMove": {
    params: oneSessionSchema,
    result: z.discriminatedUnion("state", [
      z.object({
        state: z.literal("refused"),
        reason: z.enum(moveSourceRefusals),
        message: moveMessageSchema,
      }),
      z.object({
        state: z.literal("ready"),
        bytes: safeCount(),
        fast: z.boolean().optional(),
        children,
        repository: z
          .object({
            commits: safeCount(),
            changed: safeCount(),
            untracked: safeCount(),
            bytes: safeCount(),
            ignored: safeCount().nullable(),
            problem: moveMessageSchema.optional(),
          })
          .nullable(),
        stays: z.object({
          branches: safeCount().optional(),
          terminals: safeCount(),
          previews: safeCount(),
          background: safeCount(),
          sideChats: safeCount(),
          guestLinks: safeCount(),
          automations: safeCount(),
        }),
      }),
    ]),
  },
  "sessions.decideMove": {
    params: oneSessionSchema
      .extend({
        id: z.uuid(),
        decision: z.enum(["accept", "decline", "cancel"]),
        computer: serverIdSchema.optional(),
      })
      .refine((value) => value.decision !== "accept" || !!value.computer),
    result: z.object({}),
  },
  "sessions.expectMove": {
    params: route.extend({
      resume: z.literal(true).optional(),
      project: entityIdSchema,
      wanted: choice,
      children,
      bytes: moveBytesSchema,
    }),
    result: z.discriminatedUnion("state", [
      z.object({
        state: z.literal("refused"),
        reason: z.enum(moveDestinationRefusals),
        message: moveMessageSchema,
      }),
      z.object({
        state: z.literal("ready"),
        ticket,
        expires: safeCount(),
        chosen: choice,
        children,
      }),
    ]),
  },
  "sessions.startMove": {
    params: route.extend({
      proposal: z.uuid().optional(),
      ticket,
      compareHistory: z.boolean().optional(),
    }),
    result: z.object({}),
  },
  "sessions.stopMove": control,
  "sessions.reclaimMove": control,
};
