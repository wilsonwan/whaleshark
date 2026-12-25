import { z } from "zod";
import { boundedText } from "./messages.ts";

/** An agent shows its finished work as items of the kind `proof`. */
export const proofsFeature = "proofs";

export const maxProofTitleLength = 80;
export const maxProofAdviceLength = 300;
/** `gone`: its files were removed to make room. */
export const proofStates = ["ready", "gone"] as const;

const idSchema = z
  .string()
  .max(64)
  .regex(/^[A-Za-z0-9-]+$/);

const lineOf = (length: number) =>
  boundedText(length)
    .refine(
      (text) => !/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(text),
      "expected a single line of Unicode text",
    )
    .meta({ maxLength: length });

export const proofTitleSchema = lineOf(maxProofTitleLength);
/** What the agent recommends, in a sentence. */
export const proofAdviceSchema = lineOf(maxProofAdviceLength);

export const proofShowsSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("picture") }),
  /** A picture before the change and one after it. */
  z.object({ kind: z.literal("comparison") }),
  /** A page of an item of the kind `page` in the same session. */
  z.object({ kind: z.literal("prototype"), page: idSchema }),
]);

/** What an agent built, for the person to look at. */
export const proofItemSchema = z.object({
  kind: z.literal("proof"),
  proof: idSchema,
  title: proofTitleSchema,
  advice: proofAdviceSchema,
  shows: proofShowsSchema,
  state: z.enum(proofStates).catch("gone"),
});

export const proofPictures = ["picture", "before", "after"] as const;

export type ProofPicture = (typeof proofPictures)[number];
export type ProofShows = z.output<typeof proofShowsSchema>;
export type ProofItem = z.output<typeof proofItemSchema>;
