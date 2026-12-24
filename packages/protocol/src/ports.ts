import { z } from "zod";
import { entityIdSchema } from "./directory.ts";
import { boundedText } from "./messages.ts";

export const sessionPortsFeature = "session-ports";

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
});

export type SessionPort = z.output<typeof sessionPortSchema>;

export const portMethods = {
  /**
   * Lists the TCP ports that a stream of the session can reach and on which a program listens that
   * works in the session's folder.
   */
  "ports.list": {
    params: z.object({ session: entityIdSchema }),
    result: z.object({
      /** By number, each port once. */
      ports: z.array(sessionPortSchema).max(maxSessionPorts),
    }),
  },
};
