import { listedComputerSchema } from "@whaleshark/protocol";
import { z } from "zod";

/** The version of what the two computers say. The one that asks names it in its first line. */
export const linkVersion = 1;
/** The most bytes in one line, in either direction. */
export const maxLinkLineBytes = 64 * 1024;
/** How often the computer that asks says that it is there, and how long the other one waits. */
export const hereMs = 60_000;
export const silentMs = 2.5 * hereMs;

const greetingSchema = z.object({ link: z.int().min(1).max(1000) });
const askedSchema = z.discriminatedUnion("do", [
  z.object({ do: z.literal("here") }),
  /** Its person ended the link there. */
  z.object({ do: z.literal("end") }),
]);
const saidSchema = z.discriminatedUnion("is", [
  z.object({ is: z.literal("open"), link: z.int().min(1).max(1000) }),
  z.object({ is: z.literal("here") }),
  /** Its person ended the link here. */
  z.object({ is: z.literal("ended") }),
  /** Where it can be reached now. */
  z.object({ is: z.literal("at"), addresses: listedComputerSchema.shape.addresses }),
]);
export type Asked = z.output<typeof askedSchema>;
export type Said = z.output<typeof saidSchema>;

function read<T>(line: Uint8Array, schema: z.ZodType<T>): T | undefined {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(line);
    return schema.safeParse(JSON.parse(text)).data;
  } catch {
    return undefined;
  }
}

export const readGreeting = (line: Uint8Array) => read(line, greetingSchema)?.link;
export const readAsked = (line: Uint8Array): Asked | undefined => read(line, askedSchema);
export const readSaid = (line: Uint8Array): Said | undefined => read(line, saidSchema);
export const written = (message: Asked | Said | { link: number }) => `${JSON.stringify(message)}\n`;
