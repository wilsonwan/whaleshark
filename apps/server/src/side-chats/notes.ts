const state = (working: boolean) =>
  working
    ? "The session is at work now, so its files may change while you read them."
    : "The session is not at work now.";

/** Goes before the first question of a side chat. It also keeps a question from being a command. */
export function openingNote(tools: readonly string[], working: boolean): string {
  return `[Side chat] The person asks this in a side chat beside the session above. You are a copy of it: the session goes on without you, and never sees what is said here. Do not continue its work. You can only read, with these tools of whaleshark: ${tools.join(", ")}. You have no other tool, so you cannot change a file or run a command; if the person wants that, say that they can ask the session. Files may differ from what you saw earlier, so read them again when it matters. ${state(working)} Answer the question itself, briefly and in the person's language.\n\n`;
}

export function laterNote(working: boolean): string {
  return `[Side chat, read only. ${state(working)}]\n\n`;
}
