import { closeSync, constants, fsyncSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  computerLinksMethods,
  maxAgentsAtOnce,
  maxHubMembers,
  permissionModeSchema,
  phonePublicKeySchema,
  serverIdSchema,
  shareTurns,
} from "@whaleshark/protocol";
import { z } from "zod";
import { isSystemError, osReason } from "../exit.ts";
import { createPartial, writeBytes } from "../stored-files.ts";

const { computer, name, user, addresses, hostKeys } =
  computerLinksMethods["computerLinks.join"].params.shape;
const toSchema = z.object({
  computer,
  name,
  key: phonePublicKeySchema,
  /** Missing until an app told how to reach it. */
  way: z
    .object({
      user,
      addresses,
      hostKeys,
      /** Where it said since that it can be reached. */
      told: addresses.optional(),
      /** Where it was last. */
      last: addresses.element.optional(),
    })
    .optional(),
});
const fromSchema = z.object({
  computer,
  name,
  key: phonePublicKeySchema,
  /** The id of its line in `authorized_keys`. */
  line: z.string().regex(/^[0-9a-f]{32}$/),
  lastAt: z.number().nullable(),
});
const keptSchema = z.object({
  version: z.literal(1),
  hub: serverIdSchema.nullable(),
  uses: z.boolean(),
  takes: z.boolean(),
  /** The highest permission mode for the work of others here. Without it, theirs counts. */
  most: permissionModeSchema.optional(),
  /** Whether this server may choose the computer for new work. */
  shares: z.boolean().optional(),
  turn: z.enum(shareTurns).optional(),
  /** Without it, the size of this computer counts. */
  atOnce: z.int().min(1).max(maxAgentsAtOnce).optional(),
  to: z.array(toSchema).max(maxHubMembers),
  from: z.array(fromSchema).max(maxHubMembers),
  out: z.array(serverIdSchema).max(maxHubMembers),
});
export type Kept = z.output<typeof keptSchema>;
export type To = Kept["to"][number];
export type From = Kept["from"][number];

const nothing = (): Kept => ({
  version: 1,
  hub: null,
  uses: false,
  takes: false,
  shares: false,
  to: [],
  from: [],
  out: [],
});

/**
 * What a person allowed between this computer and others, in a file of its own. A rollback restores
 * the database, and would bring back a link that was ended since.
 */
export class LinkStore {
  readonly #path: string;
  #kept: Kept;

  constructor(dataDir: string, log: (line: string) => void) {
    this.#path = join(dataDir, "computer-links.json");
    this.#kept = this.#read(log);
  }

  get kept(): Readonly<Kept> {
    return this.#kept;
  }

  /** Throws when the disk does not take it. What runs now goes by the change all the same. */
  change(change: Partial<Omit<Kept, "version">>): void {
    this.#kept = { ...this.#kept, ...change };
    this.#write();
  }

  clear(): void {
    this.change(nothing());
  }

  #read(log: (line: string) => void): Kept {
    try {
      const text = readFileSync(this.#path, {
        encoding: "utf8",
        flag: constants.O_RDONLY | constants.O_NOFOLLOW,
      });
      return keptSchema.parse(JSON.parse(text));
    } catch (error) {
      if (!isSystemError(error) || error.code !== "ENOENT")
        log(`The links to other computers could not be read, so there are none: ${reason(error)}`);
      return nothing();
    }
  }

  #write(): void {
    const partial = `${this.#path}.partial`;
    rmSync(partial, { force: true });
    const fd = createPartial(partial);
    try {
      writeBytes(fd, Buffer.from(JSON.stringify(this.#kept)));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(partial, this.#path);
  }
}

const reason = (error: unknown) => (isSystemError(error) ? osReason(error) : "it is damaged");
