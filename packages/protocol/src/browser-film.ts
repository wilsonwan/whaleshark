import { z } from "zod";
import { transferSchema } from "./terminals.ts";

/** The app can film the browser that a person shares with a session, see `browser.film`. */
export const browserFilmFeature = "browserFilm";

/** Why a film ended: the server asked, the person pressed stop, or it did not work. */
const filmEndings = ["asked", "person", "failed"] as const;
export type BrowserFilmEnding = (typeof filmEndings)[number];

/** The last word about a film. Nothing comes on its transfer after it. */
export const browserFilmEnded = {
  params: z.object({ transfer: transferSchema, reason: z.enum(filmEndings) }),
  result: z.object({}),
};

export const browserEndFilm = { data: z.object({ transfer: transferSchema }) };
