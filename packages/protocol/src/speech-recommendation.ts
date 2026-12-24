import { z } from "zod";
import { dictationModelIdSchema } from "./dictation.ts";

/** A server that announces it answers `dictation.recommend`. */
export const speechRecommendationFeature = "dictation-recommend";

export const maxSpokenLanguages = 32;

/** A BCP 47 language tag, such as `en` or `zh-Hant-TW`. */
export const languageTagSchema = z
  .string()
  .max(35)
  .regex(/^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/, "expected a language tag");

export const speechRecommendationMethods = {
  /**
   * Gives the speech model to offer a person who has none yet: the one chosen in the settings,
   * else the first that hears their languages and runs well on the server's computer. Null when
   * none does.
   */
  "dictation.recommend": {
    params: z.object({
      /** What the person speaks, the most used first. */
      languages: z.array(languageTagSchema).min(1).max(maxSpokenLanguages),
    }),
    result: z.object({ model: dictationModelIdSchema.nullable() }),
  },
};
