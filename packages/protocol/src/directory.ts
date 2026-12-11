import { z } from "zod";
import { boundedText, jsonObject, safeCount } from "./messages.ts";
import { maxPathLength } from "./paths.ts";

/**
 * The directory: the latest state of each entity the server owns, with a sequence number for
 * every change. The README describes the rules; this file holds their schemas.
 */

/** The longest entity `id`, in characters. */
export const maxEntityIdLength = 200;
/** The longest directory epoch, in characters. */
export const maxEpochLength = 100;
/** The longest machine name, in characters. */
export const maxMachineNameLength = 255;
/** The longest project name, in characters. */
export const maxProjectNameLength = 100;

/** An entity's `id`: 1 to 200 characters, opaque to clients. */
export const entityIdSchema = boundedText(maxEntityIdLength);

/**
 * The entity kinds: the schema of each kind's `data`. A later version adds a kind by adding an
 * entry, and a field to a kind's `data` by growth. Kinds are lowercase ASCII words.
 */
export const entityKinds = {
  /** The machine the server runs on. There is exactly one, and it is never removed. */
  machine: { data: z.object({ name: boundedText(maxMachineNameLength) }) },
  /** A folder on the machine, added by the user. None is removed in this version. */
  project: {
    data: z.object({
      /** The project's name, for people. Two projects may have the same name. */
      name: boundedText(maxProjectNameLength),
      /** The folder's real path. No two projects have the same path. */
      path: boundedText(maxPathLength),
    }),
  },
} as const satisfies Record<string, { data: z.ZodType<Record<string, unknown>> }>;

export type EntityKind = keyof typeof entityKinds;

/** An entity of a kind this version knows, with its data parsed. */
export type Entity = {
  [K in EntityKind]: {
    kind: K;
    /** Opaque to clients. The pair of `kind` and `id` names an entity. */
    id: string;
    /** The `seq` of the entity's last change. */
    seq: number;
    /** The entity's whole latest state. */
    data: z.output<(typeof entityKinds)[K]["data"]>;
  };
}[EntityKind];

export type MachineEntity = Extract<Entity, { kind: "machine" }>;
export type ProjectEntity = Extract<Entity, { kind: "project" }>;

/** The schema of a kind's `data`, or undefined for a kind this version does not know. */
export function entityDataSchema(kind: string): z.ZodType<Record<string, unknown>> | undefined {
  const table: Readonly<Record<string, { data: z.ZodType<Record<string, unknown>> }>> = entityKinds;
  return Object.hasOwn(table, kind) ? table[kind]?.data : undefined;
}

/** The fields every entity has, whatever its kind. A received kind is only checked to be a string. */
const entityEnvelopeSchema = z.object({
  kind: z.string(),
  id: entityIdSchema,
  seq: safeCount(),
  data: jsonObject,
});

/**
 * A list of entities. An entity of a kind this version does not know is left out, so that an
 * older client meets a newer server's kinds without failing. The `data` of a known kind is read
 * by that kind's schema, which drops the fields it does not know.
 */
export const entityListSchema = z.array(entityEnvelopeSchema).transform((list, context) => {
  const known: Entity[] = [];
  for (const [index, entity] of list.entries()) {
    const schema = entityDataSchema(entity.kind);
    if (!schema) continue;
    const data = schema.safeParse(entity.data);
    if (!data.success) {
      for (const issue of data.error.issues) {
        context.issues.push({
          code: "custom",
          message: issue.message,
          path: [index, "data", ...issue.path],
          input: entity.data,
        });
      }
      continue;
    }
    known.push({ kind: entity.kind, id: entity.id, seq: entity.seq, data: data.data } as Entity);
  }
  return known;
});

/** A directory epoch: made fresh each time the server starts. */
export const epochSchema = boundedText(maxEpochLength);

/** "I hold the directory as it was at this `seq` of this epoch." */
export const cursorSchema = z.object({ epoch: epochSchema, seq: safeCount() });

export type Cursor = z.output<typeof cursorSchema>;

export const directorySubscribeParamsSchema = z.object({
  /** The cursor the client holds. Without one, the reply is a reset. */
  cursor: cursorSchema.optional(),
});

export const directorySubscribeResultSchema = z.object({
  /** The directory's current epoch. */
  epoch: epochSchema,
  /** The directory's current `seq`. */
  seq: safeCount(),
  /** True when `entities` is the whole directory, to replace what the client holds. */
  reset: z.boolean(),
  /** Every entity on a reset; otherwise every entity changed since the cursor, at its latest. */
  entities: entityListSchema,
});

export type DirectorySubscribeResult = z.output<typeof directorySubscribeResultSchema>;

export const directoryChangedSchema = z
  .object({
    /** The directory's epoch. */
    epoch: epochSchema,
    /** The `seq` the receiver must hold for this change to follow on. */
    previous: safeCount(),
    /** The `seq` after the change. */
    seq: safeCount(),
    /** The entities that changed, in their latest state. */
    entities: entityListSchema,
  })
  .refine((change) => change.seq > change.previous, {
    message: "expected seq to be above previous",
    path: ["seq"],
  });

export type DirectoryChanged = z.output<typeof directoryChangedSchema>;
