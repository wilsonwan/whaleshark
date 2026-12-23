import { z } from "zod";
import { checkAttributes } from "./attributes.ts";
import { operations, type OperationName } from "./operations.ts";
import type { Checked } from "./otlp.ts";

const attributesSchema = z.record(z.string(), z.unknown());

export const spanId = /^[0-9a-f]{16}$/;
export const traceId = /^[0-9a-f]{32}$/;

const openSpansSchema = z.object({
  resource: attributesSchema,
  spans: z.array(
    z.object({
      operation: z
        .string()
        .refine((name): name is OperationName => Object.hasOwn(operations, name)),
      trace: z.string().regex(traceId),
      span: z.string().regex(spanId),
      parent: z.string().regex(spanId).optional(),
      start: z.number(),
      attributes: attributesSchema,
    }),
  ),
});

export interface OpenSpan {
  operation: OperationName;
  trace: string;
  span: string;
  parent?: string | undefined;
  start: number;
  attributes: Checked;
}

/** What was open when a server was last heard of, and what it said of itself. */
export interface OpenSpans {
  resource: Checked;
  spans: OpenSpan[];
}

const sameModel = (name: string) => name;

export function readOpenSpans(value: unknown): OpenSpans | undefined {
  const parsed = openSpansSchema.safeParse(value);
  if (!parsed.success) return undefined;
  const { resource, spans } = parsed.data;
  return {
    resource: checkAttributes(resource, sameModel),
    spans: spans.map((span) => ({
      ...span,
      attributes: checkAttributes(span.attributes, sameModel),
    })),
  };
}
