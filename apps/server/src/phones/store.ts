import { fileMode, readPrivateText } from "../private-files.ts";
import { closeSync, fsyncSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { isSystemError, osReason } from "../exit.ts";
import { createPartial, writeBytes } from "../stored-files.ts";

const noteSchema = z.object({
  name: z.string(),
  /** Null when the server does not know it. */
  addedAt: z.number().nullable(),
  lastConnectedAt: z.number().nullable(),
  /** Missing until an app connected. */
  device: z.enum(["phone", "computer"]).optional(),
});
export type PhoneNote = z.output<typeof noteSchema>;
const fileSchema = z.object({ version: z.literal(1), phones: z.record(z.string(), noteSchema) });

/**
 * What the server notes about each phone, in a file of its own. A rollback restores the database,
 * and would forget the phones whose keys are still in `authorized_keys`.
 */
export class PhoneNotes {
  #path: string;
  #log: (line: string) => void;
  #notes: Map<string, PhoneNote>;

  constructor(dataDir: string, log: (line: string) => void) {
    this.#path = join(dataDir, "phones.json");
    this.#log = log;
    this.#notes = this.#read();
  }

  get(id: string): PhoneNote | undefined {
    return this.#notes.get(id);
  }

  set(id: string, note: PhoneNote): void {
    this.#notes.set(id, note);
    this.#write();
  }

  delete(id: string): void {
    if (this.#notes.delete(id)) this.#write();
  }

  #read(): Map<string, PhoneNote> {
    try {
      const text = readPrivateText(this.#path);
      return new Map(Object.entries(fileSchema.parse(JSON.parse(text)).phones));
    } catch (error) {
      if (!isSystemError(error) || error.code !== "ENOENT")
        this.#log("The notes about paired phones could not be read, so their names are lost");
      return new Map();
    }
  }

  #write(): void {
    const partial = `${this.#path}.partial`;
    try {
      fileMode(this.#path);
      fileMode(partial);
      rmSync(partial, { force: true });
      const fd = createPartial(partial);
      try {
        const value = { version: 1, phones: Object.fromEntries(this.#notes) };
        writeBytes(fd, Buffer.from(JSON.stringify(value)));
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      renameSync(partial, this.#path);
    } catch (error) {
      this.#log(`The notes about paired phones could not be written: ${osReason(error)}`);
    }
  }
}
