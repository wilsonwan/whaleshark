import { forwardedSchema, messageAttachmentsSchema } from "@whaleshark/protocol";
import { z } from "zod";
import type { StoredStart } from "./suggestion-store.ts";
import { threadLink } from "./thread-link.ts";

/** The first message of a thread that waits in line, in full, with its files and its mark. */
export const startMessageSchema = z.object({
  text: z.string(),
  forwarded: forwardedSchema.optional(),
  files: messageAttachmentsSchema.readonly().optional(),
});

/** What the coordinator gets for a thread that waits in line. */
export const waiting = (thread: string) => ({
  thread,
  waits: true,
  note: "As many threads work as the person allows. This one waits in line and starts by itself, so do not start it again and do not wait for it. mission_part with dropped takes it out.",
});

/** What was chosen for a thread, without what is known of its last start. */
export function onlyChoices(start: StoredStart): StoredStart {
  const {
    changed: _changed,
    planned: _planned,
    fromCoordinator: _fromCoordinator,
    message: _message,
    awayRetry: _awayRetry,
    wakeMe: _wakeMe,
    ...choices
  } = start;
  return choices;
}

export function withoutMessage({
  message: _message,
  awayRetry: _awayRetry,
  ...start
}: StoredStart): StoredStart {
  return start;
}

/** What the first message of a thread from the line says of itself and of who wanted it. */
export function marksOf({ message, changed, planned, fromCoordinator }: StoredStart) {
  const suggestion = changed ? { changed } : {};
  return {
    ...(message?.forwarded && { forwarded: message.forwarded }),
    ...(!fromCoordinator && { suggestion, isPersonsWish: true as const }),
    ...(fromCoordinator && !planned && { suggestion }),
  };
}

export const couldNotStart = (thread: { id: string; title: string }, problem: string) =>
  `The thread ${threadLink(thread)} could not start and left the line: ${problem}`;
