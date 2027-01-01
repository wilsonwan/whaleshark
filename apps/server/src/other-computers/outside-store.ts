import { fileMode, readPrivateText } from "../private-files.ts";
import { closeSync, fsyncSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { hostKeySchema, maxHostKeys } from "@whaleshark/protocol";
import { z } from "zod";
import { isSystemError, osReason } from "../exit.ts";
import type { ReachedAt } from "../phones/outside.ts";
import { createPartial, writeBytes } from "../stored-files.ts";

const maxKept = 2;

const fileSchema = z.object({
  version: z.literal(1),
  reached: z
    .array(
      z.object({
        host: z.string(),
        port: z.number(),
        keys: z.array(hostKeySchema).max(maxHostKeys),
      }),
    )
    .max(maxKept),
});

/** Where clients reached this computer from outside, so that a restart does not forget it. */
export class OutsideAddresses {
  readonly #path: string;
  readonly #log: (line: string) => void;
  #list: ReachedAt[];

  constructor(dataDir: string, log: (line: string) => void) {
    this.#path = join(dataDir, "reached.json");
    this.#log = log;
    this.#list = this.#read();
  }

  get list(): readonly ReachedAt[] {
    return this.#list;
  }

  /** False when it is there already, as it is told now. */
  add(reached: ReachedAt): boolean {
    const known = this.#list.some((one) => JSON.stringify(one) === JSON.stringify(reached));
    if (known) return false;
    const others = this.#list.filter(
      ({ host, port }) => host !== reached.host || port !== reached.port,
    );
    this.#list = [reached, ...others].slice(0, maxKept);
    this.#write();
    return true;
  }

  #read(): ReachedAt[] {
    try {
      const text = readPrivateText(this.#path);
      return fileSchema.parse(JSON.parse(text)).reached;
    } catch (error) {
      if (!isSystemError(error) || error.code !== "ENOENT")
        this.#log("The addresses of this computer from outside could not be read");
      return [];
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
        writeBytes(fd, Buffer.from(JSON.stringify({ version: 1, reached: this.#list })));
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      renameSync(partial, this.#path);
    } catch (error) {
      this.#log(
        `The addresses of this computer from outside could not be written: ${osReason(error)}`,
      );
    }
  }
}
