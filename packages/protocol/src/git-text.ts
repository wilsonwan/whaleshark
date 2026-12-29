import { z } from "zod";

/**
 * A server takes the settings `gitTextStyle`, `gitTextRules`, `pullRequestTemplate` and
 * `dropAgentCredit`, and `gitText` in `projects.setChoices`.
 */
export const gitTextRulesFeature = "git-text-rules";

export const maxGitTextRulesBytes = 2000;

const encoder = new TextEncoder();
const controlCharacter = /(?![\n\t])\p{Cc}/u;

export const gitTextStyleSchema = z.enum(["repository", "conventional", "custom"]);
export type GitTextStyle = z.output<typeof gitTextStyleSchema>;

export const gitTextRulesSchema = z
  .string()
  .refine(
    (text) => encoder.encode(text).length <= maxGitTextRulesBytes,
    `expected at most ${maxGitTextRulesBytes} bytes`,
  )
  .refine(
    (text) => !controlCharacter.test(text),
    "expected no control character except line feeds and tabs",
  );

/** `rules` stay with every style. With `inherit`, the settings of the computer count. */
export const projectGitTextSchema = z.object({
  style: z.enum(["inherit", ...gitTextStyleSchema.options]),
  rules: gitTextRulesSchema,
});
export type ProjectGitText = z.output<typeof projectGitTextSchema>;
