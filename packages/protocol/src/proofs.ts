import { z } from "zod";
import { boundedText, safeCount } from "./messages.ts";

/** An agent shows its finished work as items of the kind `proof`. */
export const proofsFeature = "proofs";

export const maxProofTitleLength = 80;
export const maxProofAdviceLength = 300;
/** The longest video of a proof, in milliseconds. */
export const maxProofVideoMs = 3 * 60_000;
/** The most bytes of the video of a proof. */
export const maxProofVideoBytes = 64 * 1024 ** 2;
export const maxProofSentences = 60;
export const maxProofSentenceLength = 300;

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
export const proofSentenceSchema = lineOf(maxProofSentenceLength);

export const proofSentencesSchema = z
  .array(
    z.object({
      /** When it begins, in milliseconds from the start of the video. */
      at: safeCount().max(maxProofVideoMs),
      text: proofSentenceSchema,
    }),
  )
  .max(maxProofSentences)
  .refine(
    (sentences) =>
      sentences.every(({ at }, index) => index === 0 || sentences[index - 1]!.at <= at),
    "expected the sentences in the order of their times",
  );

export const proofShowsSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("picture") }),
  /** A picture before the change and one after it. */
  z.object({ kind: z.literal("comparison") }),
  /** A page of an item of the kind `page` in the same session. */
  z.object({ kind: z.literal("prototype"), page: idSchema }),
  /**
   * An MP4 file with H.264 and no sound. The picture may turn during it, so `width` and `height`
   * are those of the first one.
   */
  z.object({
    kind: z.literal("video"),
    width: z.int().min(1).max(10_000),
    height: z.int().min(1).max(10_000),
    size: safeCount().max(maxProofVideoBytes),
    /** The last picture stands until then, also where the file ends earlier. */
    duration: safeCount().max(maxProofVideoMs),
    sentences: proofSentencesSchema,
  }),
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

/** `picture` is that of a `picture`, and one of the end of a `video`. */
export const proofPictures = ["picture", "before", "after"] as const;

export type ProofPicture = (typeof proofPictures)[number];
export type ProofSentence = z.output<typeof proofSentencesSchema>[number];
export type ProofShows = z.output<typeof proofShowsSchema>;
export type ProofItem = z.output<typeof proofItemSchema>;
