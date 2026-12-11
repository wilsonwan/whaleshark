import { z } from "zod";

/** One entry of the method table: the schema of the method's params and of its result. */
export interface MethodSpec {
  params: z.ZodType<Record<string, unknown>>;
  result: z.ZodType<Record<string, unknown>>;
}

/**
 * The method table: the only place a method is declared. A server answers exactly these methods,
 * and a client checks each result against its entry. A later version adds a method by adding an
 * entry here and a handler in the server. Objects drop the fields they do not know.
 */
export const methods = {
  /** Checks that the connection is alive and that the server answers. */
  ping: { params: z.object({}), result: z.object({}) },
} as const satisfies Record<string, MethodSpec>;

export type MethodName = keyof typeof methods;

/** What a caller passes as a method's params. */
export type Params<M extends MethodName> = z.input<(typeof methods)[M]["params"]>;

/** A method's params, as parsed by its schema: what a server's handler is given. */
export type ParsedParams<M extends MethodName> = z.output<(typeof methods)[M]["params"]>;

/** A method's result, as parsed by its schema. */
export type Result<M extends MethodName> = z.output<(typeof methods)[M]["result"]>;

export function isMethodName(name: string): name is MethodName {
  return Object.hasOwn(methods, name);
}

/**
 * The event table, filled the same way. It is empty in this version: a reader ignores every event,
 * and a later version adds the first ones here.
 */
export const events = {} as const satisfies Record<string, z.ZodType<Record<string, unknown>>>;

export type EventName = keyof typeof events;

/** The schema of an event's data, or undefined for an event this version does not know. */
export function eventDataSchema(name: string): z.ZodType<Record<string, unknown>> | undefined {
  const table: Readonly<Record<string, z.ZodType<Record<string, unknown>>>> = events;
  return Object.hasOwn(table, name) ? table[name] : undefined;
}
