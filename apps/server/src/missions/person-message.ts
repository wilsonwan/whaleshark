import type { DatabaseSync } from "node:sqlite";
import {
  messageAttachmentsSchema,
  namedThreadsSchema,
  startsWithCommand,
  type Attachment,
  type NamedThreads,
} from "@whaleshark/protocol";
import { ActionError } from "../sessions.ts";

/** How many of the person's messages are looked through for one that begins with given words. */
export const maxPersonMessages = 50;

export interface PersonMessage {
  text: string;
  attachments: Attachment[];
  /** The threads that it names. */
  names: NamedThreads;
}

export const plain = (text: string) => text.trim().replace(/\s+/gu, " ").toLowerCase();

/**
 * The latest message that the person wrote into a conversation, or the latest of the last ones
 * that begins with the given words. Commands do not count.
 */
export function personMessage(
  db: DatabaseSync,
  session: string,
  begins: string | undefined,
): PersonMessage {
  const start = begins === undefined ? "" : plain(begins);
  const rows = db
    .prepare(
      `SELECT json_extract(body, '$.text') AS text, json_extract(body, '$.attachments') AS files,
         json_extract(body, '$.names') AS names
       FROM timeline_items WHERE session_id = ? AND json_extract(body, '$.kind') = 'user'
         AND json_extract(body, '$.from') IS NULL AND json_extract(body, '$.automatic') IS NULL
         AND json_extract(body, '$.news') IS NULL
       ORDER BY seq DESC`,
    )
    .iterate(session);
  let count = 0;
  for (const row of rows) {
    const text = String(row.text);
    if (text.startsWith("/") && startsWithCommand(text)) continue;
    if (++count > maxPersonMessages || (begins !== undefined && start === "")) break;
    if (!plain(text).startsWith(start)) continue;
    const list = (value: unknown): unknown => JSON.parse(typeof value === "string" ? value : "[]");
    return {
      text,
      attachments: messageAttachmentsSchema.safeParse(list(row.files)).data ?? [],
      names: namedThreadsSchema.safeParse(list(row.names)).data ?? [],
    };
  }
  throw new ActionError(
    "invalid_input",
    begins === undefined
      ? "The person wrote no message in this chat that can be passed on"
      : `None of the last ${maxPersonMessages} messages of the person begins with these words. Give the first words exactly, or leave out begins for the latest message`,
  );
}
