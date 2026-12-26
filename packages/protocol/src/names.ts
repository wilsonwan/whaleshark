import { boundedText } from "./messages.ts";

/** The longest entity `id`, in characters. */
export const maxEntityIdLength = 200;
/** An entity's `id`: 1 to 200 characters, opaque to clients. */
export const entityIdSchema = boundedText(maxEntityIdLength);

const invisible = /[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u;
/** One short line that shows as it is: no control or invisible character, and no edge of blanks. */
export const plainNameSchema = (max: number) =>
  boundedText(max).refine(
    (text) => !invisible.test(text) && text.trim() === text,
    "expected one line of visible text",
  );
