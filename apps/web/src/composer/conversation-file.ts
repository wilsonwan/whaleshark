import { maxFileBytes } from "@whaleshark/protocol";
import { ready, splitId, type SessionSource } from "../sessions";
import { attachmentLimit, withUploadSlot } from "./attachments";
import type { Draft } from "./drafts";
import type { ReferenceOffer } from "./offers";

export async function conversationFile(
  source: SessionSource,
  draft: Draft,
  offer: ReferenceOffer,
  signal: AbortSignal,
) {
  const { machine, id } = offer.transcript!;
  const from = source.forMachine?.(machine) ?? source;
  const connection = from.getConnection();
  const destination = source.getConnection();
  const check = (size: number) => {
    signal.throwIfAborted();
    if (
      !ready(connection) ||
      from.getConnection() !== connection ||
      source.getConnection() !== destination
    )
      throw new Error("The connection changed. Try attaching the conversation again.");
    if (size > maxFileBytes) throw new Error("The conversation is too large to attach as a file.");
    const problem = attachmentLimit(draft.read().chips, size);
    if (problem) throw new Error(problem);
  };
  const pages: string[] = [];
  let before: number | undefined;
  const encoder = new TextEncoder();
  let size = encoder.encode(offer.name).length;
  check(size);
  for (;;) {
    const { items, hasOlder } = await from.fetchTimeline(id, before);
    const page = items
      .map((item) => {
        if (item.kind === "agent") return "\n\n" + item.author + ":\n" + item.text;
        if (item.kind === "user" && !item.news) {
          const sender = !item.forwarded && item.from?.session;
          const speaker = item.automatic
            ? "Automation"
            : sender
              ? "Session " + (splitId(sender)?.id ?? sender)
              : "User";
          return "\n\n" + speaker + ":\n" + item.text;
        }
        return "";
      })
      .join("");
    pages.push(page);
    size += encoder.encode(page).length;
    check(size);
    if (!hasOlder) break;
    const next = items[0]?.seq;
    if (next === undefined || (before !== undefined && next >= before))
      throw new Error("Could not read the whole conversation.");
    before = next;
  }
  const bytes = encoder.encode(offer.name + pages.reverse().join(""));
  const name = (offer.kind === "side" ? "Side chat" : "Conversation") + ".txt";
  const result = await withUploadSlot(source, signal, () => {
    check(bytes.length);
    return source.upload(name, bytes, signal, true);
  });
  check(bytes.length);
  if (!result.ok) throw new Error(result.failure.message);
  return result.value;
}
