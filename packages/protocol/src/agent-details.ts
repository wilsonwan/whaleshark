import { z } from "zod";
import { agentIdSchema } from "./agent-identity.ts";

/** The longest name a person gives an agent, in characters. */
export const maxAgentNameLength = 40;
export const maxDetailedAgents = 64;
/** The most the `agentDetails` setting takes, encoded. */
export const maxAgentDetailsBytes = 8 * 1024;

const controlCharacter = /\p{Cc}/u;

export const agentNameSchema = z
  .string()
  .refine((name) => name.length > 0, "expected a name")
  .refine(
    (name) => Array.from(name).length <= maxAgentNameLength,
    `expected at most ${maxAgentNameLength} characters`,
  )
  .refine((name) => !controlCharacter.test(name), "expected no control character")
  .refine((name) => name === name.trim(), "expected no white space at either end");

export const agentColourSchema = z
  .string()
  .regex(/^#[0-9a-f]{6}$/, "expected # and six lower-case hexadecimal digits");

export const agentLookSchema = z.object({
  /** Absent for the usual name. */
  name: agentNameSchema.optional(),
  /** Absent for the usual look. */
  colour: agentColourSchema.optional(),
});
export type AgentLook = z.output<typeof agentLookSchema>;

/** What a person chose for an agent beside its preferences. */
export const agentDetailSchema = agentLookSchema.extend({
  /** The person took the agent out of the list on this computer. It counts only with `off`. */
  removed: z.literal(true).optional(),
});
export type AgentDetail = z.output<typeof agentDetailSchema>;

/** By agent. A field that a reader does not know is ignored, and an agent without any is left out. */
export const agentDetailsSchema = z
  .record(agentIdSchema, agentDetailSchema)
  .refine(
    (agents) => Object.keys(agents).length <= maxDetailedAgents,
    `expected at most ${maxDetailedAgents} agents`,
  )
  .refine(
    (agents) => new TextEncoder().encode(JSON.stringify(agents)).length <= maxAgentDetailsBytes,
    `expected at most ${maxAgentDetailsBytes} bytes`,
  )
  .transform((agents): Record<string, AgentDetail> =>
    Object.fromEntries(Object.entries(agents).filter(([, own]) => Object.keys(own).length > 0)),
  );
export type AgentDetails = z.output<typeof agentDetailsSchema>;

/** The colours an app offers for an agent. A person may choose any other. */
export const agentColours = [
  { name: "Red", value: "#d14343" },
  { name: "Orange", value: "#d4692a" },
  { name: "Amber", value: "#b57f0e" },
  { name: "Lime", value: "#7a9420" },
  { name: "Green", value: "#2e9457" },
  { name: "Teal", value: "#1c9488" },
  { name: "Sky", value: "#2a8fc4" },
  { name: "Blue", value: "#3a6fe0" },
  { name: "Violet", value: "#7757dc" },
  { name: "Purple", value: "#a24fc8" },
  { name: "Pink", value: "#cf4a8f" },
  { name: "Grey", value: "#6e7683" },
] as const;
