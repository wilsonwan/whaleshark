import { z } from "zod";
import { boundedText } from "./messages.ts";

/** The longest entity `id`, in characters. */
export const maxEntityIdLength = 200;
/** An entity's `id`: 1 to 200 characters, opaque to clients. */
export const entityIdSchema = boundedText(maxEntityIdLength);
export const missionIdSchema = z.string().regex(/^[A-Za-z0-9_-]{22}$/);
/** The longest title of a mission, in characters. */
export const maxMissionTitleLength = 100;
export const missionTitleSchema = boundedText(maxMissionTitleLength).refine(
  (text) => !/\p{Cc}/u.test(text),
);
/** An open word: a client treats one it does not know as it treats null. */
export const linkWordSchema = z.string().regex(/^[a-z-]{1,32}$/);

const invisible = /[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u;
/** One short line that shows as it is: no control or invisible character, and no edge of blanks. */
export const plainNameSchema = (max: number) =>
  boundedText(max).refine(
    (text) => !invisible.test(text) && text.trim() === text,
    "expected one line of visible text",
  );
