import { z } from "zod";
import { entityIdSchema, epochSchema, missionIdSchema, type SessionSearch } from "./directory.ts";
import { safeCount } from "./messages.ts";
import { archivedQuerySchema, sessionEntitySchema } from "./sessions.ts";
import { itemIdSchema } from "./timeline.ts";

export const conversationSearchFeature = "conversation-search";

export const projectConversationSearchFeature = "project-conversation-search";

export const missionConversationSearchFeature = "mission-conversation-search";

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

export const sessionsSearchParamsSchema = z.object({
  query: archivedQuerySchema,
  project: entityIdSchema.optional(),
  /** Only the sessions of this mission: its coordinator, its threads and all their subagents. */
  mission: missionIdSchema.optional(),
});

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

export const sessionSearchFeature = "session-search";

export interface SessionHit {
  exact: boolean;
  reason?: string;
}

/** Matches lower-case words. Only a whole branch or link number takes precedence over a title. */
export function matchSession(
  session: { title: string; worktree: { branch: string } | null; search?: SessionSearch },
  project: string,
  words: readonly string[],
): SessionHit | undefined {
  const [first] = words;
  if (!first) return;
  const branch = session.search?.branch ?? session.worktree?.branch;
  const links = session.search?.links ?? [];
  const describes = (link: SessionSearch["links"][number]) =>
    `#${link.number} ${link.title}`.trimEnd();
  if (words.length === 1) {
    const numbered = links.find((link) => String(link.number) === first.replace(/^#/, ""));
    if (numbered) return { exact: true, reason: describes(numbered) };
    if (branch?.toLowerCase() === first) return { exact: true, reason: branch };
  }
  const holds = (text: string) => {
    const lower = text.toLowerCase();
    return words.every((word) => lower.includes(word));
  };
  if (holds(session.title)) return { exact: false };
  if (branch && holds(branch)) return { exact: false, reason: branch };
  const link = links.find((item) => holds(item.title));
  if (link) return { exact: false, reason: describes(link) };
  if (holds(session.title + " " + project)) return { exact: false, reason: project };
  return;
}
