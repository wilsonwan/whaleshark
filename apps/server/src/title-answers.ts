export const titleAnswers = [
  "normal",
  "plain",
  "retry",
  "long",
  "empty",
  "failure",
  "hang",
  "held",
  "swap",
  "number",
  "negation",
  "added",
  "reply",
  "boundary",
  "overflow",
] as const;

export type TitleAnswer = (typeof titleAnswers)[number];
