import { forwardedSchema, type Forwarded } from "@whaleshark/protocol";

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
