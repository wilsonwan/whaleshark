import { missionIdSchema, threadPieces, type EventData } from "@whaleshark/protocol";

type Reply = Pick<EventData<"quickReplies.changed">, "text" | "complete">;

const scheme = "thread:";

/** The words of the reply, and the id of the thread that they lead to, or null for none. */
export function quickReplyPieces(reply: Reply): { text: string; thread: string | null }[] {
  return withoutHalfAddress(reply).map(({ text, address }) => ({
    text,
    thread: missionIdSchema.safeParse(address).data ?? null,
  }));
}

export const quickReplyWords = (reply: Reply) =>
  quickReplyPieces(reply)
    .map(({ text }) => text)
    .join("");

/** The pieces of the reply, in which a link that its text ends within has an empty address. */
function withoutHalfAddress({ text, complete }: Reply) {
  const address = /\]\(([^()\s]+)$/u.exec(text)?.[1];
  if (address && (address.startsWith(scheme) || (!complete && scheme.startsWith(address)))) {
    const pieces = threadPieces(`${text.slice(0, -address.length)}${scheme})`);
    if (pieces.at(-1)?.address === "") return pieces;
  }
  return threadPieces(text);
}
