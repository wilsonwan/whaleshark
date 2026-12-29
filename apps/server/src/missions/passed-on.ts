import {
  forwardedSchema,
  type Forwarded,
  type NamedThreads,
  type StartedSuggestion,
} from "@whaleshark/protocol";

/** What a message of the coordinator is, beside its words. */
export interface MessageMarks {
  forwarded?: Forwarded | undefined;
  suggestion?: StartedSuggestion | undefined;
  names?: NamedThreads | undefined;
}

const startedLead =
  "The coordinator of the project suggested this work, and the person started it.";

/**
 * What the agent of a thread reads for a message, with what it has to know of it first. `aside` is
 * for words that were passed on.
 */
export function markedText(
  { forwarded, suggestion }: MessageMarks,
  words: string,
  aside?: string,
): string {
  const text = forwarded ? passedOnText(forwarded, words, aside) : words;
  return suggestion ? `${startedLead}\n\n${text}` : text;
}

/** What the agent of a thread reads for a message that the coordinator passed on, with an aside on it. */
export function passedOnText({ note }: Forwarded, words: string, aside?: string): string {
  const told =
    "The coordinator of the project passes on what the person wrote in the project's chat.";
  const lead = aside === undefined ? told : `${aside}\n\n${told}`;
  return note === undefined
    ? `${lead} It follows word for word.\n\n${words}`
    : `${lead} The coordinator adds:\n\n${note}\n\nWhat the person wrote, word for word:\n\n${words}`;
}

/** Reads the mark that is stored with a queued message. */
export function readForwarded(value: unknown): Forwarded | undefined {
  if (typeof value !== "string") return undefined;
  try {
    return forwardedSchema.safeParse(JSON.parse(value)).data;
  } catch {
    return undefined;
  }
}
