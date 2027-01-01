import { join } from "node:path";
import { maxEmulatorsAtOnce } from "@whaleshark/protocol";
import { z } from "zod";
import { readJsonFile, writeJsonFile } from "../dictation/json-file.ts";

/** The settings of a phone by which its screen turns, as they were. */
const turnSchema = z.object({ itself: z.boolean(), sideways: z.int().min(0).max(3) });

const notesSchema = z.object({
  enabled: z.boolean().optional().catch(undefined),
  display: z
    .record(
      z.string(),
      z.object({
        appearance: z.enum(["light", "dark", "auto"]).optional(),
        fontScale: z.number().positive().optional(),
      }),
    )
    .optional()
    .catch(undefined),
  atOnce: z.int().min(1).max(maxEmulatorsAtOnce).default(1).catch(1),
  /** The last crash of the fast way to draw, in milliseconds since 1970. */
  hostCrash: z
    .object({ pausedUntil: z.number(), triedAt: z.number().optional() })
    .optional()
    .catch(undefined),
  /** The phones whose screen is still held as somebody turned it from here. */
  turned: z.record(z.string(), turnSchema).default({}).catch({}),
});
export type Notes = z.output<typeof notesSchema>;

/** What the server remembers about the devices of its computer. */
export class DeviceNotes {
  readonly #path: string;
  readonly #log: (line: string) => void;
  #notes: Notes | undefined;

  constructor(dataDir: string, log: (line: string) => void) {
    this.#path = join(dataDir, "devices.json");
    this.#log = log;
  }

  get values(): Notes {
    return (this.#notes ??= this.#read());
  }

  /** Throws when the file cannot be written. */
  set(change: Partial<Notes>): void {
    const next = { ...this.values, ...change };
    writeJsonFile(this.#path, next);
    this.#notes = next;
  }

  #read(): Notes {
    try {
      return notesSchema.parse(readJsonFile(this.#path) ?? {});
    } catch (error) {
      this.#log(`Could not read what is known about devices: ${(error as Error).message}`);
      return notesSchema.parse({});
    }
  }
}
