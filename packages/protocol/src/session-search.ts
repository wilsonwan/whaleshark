import { z } from "zod";
import { entityIdSchema, epochSchema } from "./directory.ts";
import { safeCount } from "./messages.ts";
import { archivedQuerySchema, sessionEntitySchema } from "./sessions.ts";
import { itemIdSchema } from "./timeline.ts";

export const conversationSearchFeature = "conversation-search";

export const maxFoundSessions = 50;
export const maxFoundPieces = 64;
/** The longest line around the found words, in UTF-16 code units. */
export const maxFoundLineLength = 400;

/** A piece of the line around the found words. `found` marks what matched the query. */
export const foundPieceSchema = z.object({
  text: z.string().min(1).max(maxFoundLineLength),
  found: z.boolean(),
});

export const foundPlaceSchema = z.object({
  session: entityIdSchema,
  /** The item of the timeline that holds the words. */
  item: itemIdSchema,
  seq: safeCount(),
  /** When the item was written. */
  time: safeCount(),
  /** One line of plain text around the words, in order. */
  line: z.array(foundPieceSchema).min(1).max(maxFoundPieces),
});

export const sessionsSearchParamsSchema = z.object({ query: archivedQuerySchema });

export const sessionsSearchResultSchema = z.object({
  epoch: epochSchema,
  /** The newest place of each session with the words, newest first. */
  places: z.array(foundPlaceSchema).max(maxFoundSessions),
  /** Each session that `places` names, once. */
  sessions: z.array(sessionEntitySchema).max(maxFoundSessions),
  /** False while the server still reads older conversations, so that more may be found later. */
  complete: z.boolean(),
});

export type FoundPiece = z.output<typeof foundPieceSchema>;
export type FoundPlace = z.output<typeof foundPlaceSchema>;
