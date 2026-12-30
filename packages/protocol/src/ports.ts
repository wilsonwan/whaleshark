import { z } from "zod";
import { entityIdSchema } from "./names.ts";
import { boundedText } from "./messages.ts";
import { terminalIdSchema } from "./terminals.ts";

export const sessionPortsFeature = "session-ports";
export const sessionServersFeature = "session-servers";

/** The most ports `ports.list` gives. */
export const maxSessionPorts = 50;
/** The longest name of a program, in characters. */
export const maxPortProgramLength = 64;

export const sessionPortSchema = z.object({
  port: z.int().min(1).max(65535),
  /** A short name for the program that listens, with control characters removed. */
  program: boundedText(maxPortProgramLength).optional(),
  /** The entry of the session's `background` that serves it, where the server knows it for sure. */
  background: entityIdSchema.optional(),
  /** Absent when only the working folder matches. */
  source: z.enum(["terminal", "agent"]).optional(),
  terminal: terminalIdSchema.optional(),
  /** Identifies a particular listener on this server, not just its port. */
  stopToken: entityIdSchema.optional(),
});

export type SessionPort = z.output<typeof sessionPortSchema>;

export const portMethods = {
  /** Reachable listeners started by the session or working in its folder. */
  "ports.list": {
    params: z.object({ session: entityIdSchema }),
    result: z.object({
      /** By number, each port once. */
      ports: z.array(sessionPortSchema).max(maxSessionPorts),
    }),
  },
  "ports.stop": {
    params: z.strictObject({ session: entityIdSchema, stopToken: entityIdSchema }),
    result: z.object({}),
  },
};
