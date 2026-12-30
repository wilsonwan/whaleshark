import { gitTextRulesSchema } from "./git-text.ts";

export const sessionTitleInstructionsFeature = "session-title-instructions";

export const titleInstructionsSchema = gitTextRulesSchema.transform((text) =>
  text.trim() ? text : "",
);
