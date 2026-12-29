import type { AdapterEvent } from "../adapter.ts";

/** What a coordinator writes in place of a message when it has nothing to say to the person. */
export const quietWords = "(nothing to add)";

const opening = quietWords.slice(0, -1);
const afterOpening = /^\.?(?:\)\s*\.?\s*)?$/u;

function mayBecomeQuiet(text: string): boolean {
  const start = text.trimStart().toLowerCase();
  return start.length <= opening.length
    ? opening.startsWith(start)
    : start.startsWith(opening) && afterOpening.test(start.slice(opening.length));
}

const isQuiet = (text: string) => /^\(nothing to add\.?\)\s*\.?$/iu.test(text.trim());

type ItemEvent = Extract<AdapterEvent, { type: "item-added" | "item-changed" }>;

/** A message of which it is not known yet whether it is the quiet words. */
interface Held {
  text: string;
  events: AdapterEvent[];
}

const endsMessages: ReadonlySet<AdapterEvent["type"]> = new Set([
  "conversation-gone",
  "exited",
  "turn-ended",
  "turn-started",
]);
const addsItems: ReadonlySet<AdapterEvent["type"]> = new Set(["message-taken", "request"]);

const messageText = ({ content }: ItemEvent): string | undefined =>
  content?.kind === "agent" && typeof content.text === "string" ? content.text : undefined;

/**
 * Passes on what an agent reports, without the messages that are nothing but the quiet words. All
 * else comes through whole and in its order.
 */
export function withoutQuietWords(
  pass: (event: AdapterEvent) => void,
): (event: AdapterEvent) => void {
  const held = new Map<string, Held>();
  const dropped = new Set<string>();

  const release = (key: string) => {
    const { events } = held.get(key)!;
    held.delete(key);
    for (const event of events) pass(event);
  };
  const drop = (key: string) => {
    held.delete(key);
    dropped.add(key);
  };
  const releaseOthers = () => {
    for (const [key, { text }] of held) if (!isQuiet(text)) release(key);
  };
  const settle = (key: string, isFinished: boolean) => {
    const { text } = held.get(key)!;
    if (!mayBecomeQuiet(text)) release(key);
    else if (isFinished) (isQuiet(text) ? drop : release)(key);
  };

  const follow = (event: ItemEvent | Extract<AdapterEvent, { type: "text-appended" }>) => {
    const { key } = event;
    const message = held.get(key)!;
    message.events.push(event);
    const text = event.type === "text-appended" ? event.text : messageText(event);
    if (typeof text !== "string" || event.type === "item-added") return release(key);
    const isWhole = event.type === "item-changed" && !event.appendText;
    message.text = isWhole ? text : message.text + text;
    settle(key, event.type === "item-changed" && event.content.streaming !== true);
  };

  return (event) => {
    if (
      event.type === "item-added" ||
      event.type === "item-changed" ||
      event.type === "text-appended"
    ) {
      if (dropped.has(event.key)) return;
      if (held.has(event.key)) return follow(event);
      if (event.type !== "item-added") return pass(event);
      releaseOthers();
      const text = messageText(event);
      if (text === undefined) return pass(event);
      held.set(event.key, { text, events: [event] });
      return settle(event.key, event.content.streaming !== true);
    }
    if (endsMessages.has(event.type))
      for (const [key, { text }] of held) (isQuiet(text) ? drop : release)(key);
    else if (addsItems.has(event.type)) releaseOthers();
    pass(event);
  };
}
