import type { ThreadMention } from "@whaleshark/protocol";

/** What one item of the chat says of one thread. */
export interface ThreadNote {
  /** `started`, `sent`, `moved`, `left`, `news`, or another word that this app does not know. */
  act: string;
  thread: ThreadMention;
  /** The place of the item in the conversation. */
  seq: number;
}

const acts: Readonly<Record<string, string>> = {
  started: "Started the thread",
  sent: "Wrote to the thread",
  moved: "Moved into the project:",
  left: "Left the project:",
  news: "News from the thread",
};

/** What happened, for whom the place of the line does not say it. */
export const actWords = (act: string) => (Object.hasOwn(acts, act) ? acts[act]! : "Thread");
