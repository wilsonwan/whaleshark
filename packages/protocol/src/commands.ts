import { z } from "zod";
import { agentIdSchema } from "./agent-identity.ts";
import { entityIdSchema } from "./directory.ts";
import { gitTargetSchema } from "./git.ts";
import { boundedText } from "./messages.ts";
import { messageTextSchema } from "./sessions.ts";

export const maxCommands = 500;
/** In characters, counted as code points. */
export const maxCommandNameLength = 100;
/** In characters, counted as code points. */
export const maxCommandDescriptionLength = 1000;
/** In characters, counted as code points. */
export const maxCommandHintLength = 200;

/** What the user types after `/`. */
export const commandNameSchema = boundedText(maxCommandNameLength).refine(
  (name) => !/[\s\p{Cc}]/u.test(name) && !name.startsWith("/"),
  "expected a name with no white space, no control character and no leading /",
);

export const agentCommandSchema = z.object({
  name: commandNameSchema,
  description: boundedText(maxCommandDescriptionLength).nullable(),
  /** What the command's arguments look like, such as `<file>`. */
  hint: boundedText(maxCommandHintLength).nullable(),
  /** Whether it is a skill, as far as the server knows. */
  skill: z.literal(true).optional().catch(undefined),
  /** The server found a local file for this skill in the requested target. */
  canInsertText: z.literal(true).optional().catch(undefined),
});

export type AgentCommand = z.output<typeof agentCommandSchema>;

export const sessionsCommandsParamsSchema = z.object({
  session: entityIdSchema,
});

export const sessionsCommandsResultSchema = z.object({
  /** The list the agent reported last, in its order. */
  commands: z.array(agentCommandSchema).max(maxCommands),
  /** Whether the agent has reported a list since the server started. */
  known: z.boolean(),
});

export type SessionsCommandsResult = z.output<typeof sessionsCommandsResultSchema>;

export const skillsFeature = "skills";
export const skillTextFeature = "skill-text";

export const skillsListParamsSchema = z.object({
  agent: agentIdSchema,
  target: gitTargetSchema,
});

export const skillsListResultSchema = z.object({
  /** By name. Each has `skill`. */
  skills: z.array(agentCommandSchema).max(maxCommands),
  /** Skills remain available by name when the local lookup could not finish. */
  localFailure: boundedText(maxCommandDescriptionLength).optional(),
});

export type SkillsListResult = z.output<typeof skillsListResultSchema>;

export const skillsReadParamsSchema = skillsListParamsSchema
  .extend({ name: commandNameSchema })
  .strict();

export const skillsReadResultSchema = z.object({ text: messageTextSchema });

export type SkillsReadResult = z.output<typeof skillsReadResultSchema>;

export function startsWithCommand(text: string) {
  return /^\s*\/[^\s/]+(?:\s|$)/u.test(text);
}
