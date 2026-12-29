import type { CardPlace } from "../missions";
import { type AgentMessage, startsTurn, type TimelineItem } from "./model";
import { endsTurn, isNewsItem, isSentence } from "./thread-notes";
import type { TimelineRow } from "./work";

interface Said {
  item: AgentMessage;
  /** The place of its row. */
  index: number;
}

/** What the coordinator wrote after one message of the person. */
export interface Answer {
  said: Said[];
  isFinished: boolean;
}

const isWrittenByPerson = (item: TimelineItem | undefined) =>
  item?.kind === "user" &&
  !isNewsItem(item) &&
  item.automatic === undefined &&
  item.from === undefined;

/**
 * The answers among the rows. The last one is finished only when nothing can follow the rows, which
 * `isAtRest` says, unless something among them ends it.
 */
export function answersIn(rows: readonly TimelineRow[], isAtRest: boolean): readonly Answer[] {
  const answers: Answer[] = [];
  let open: Answer | undefined;
  rows.forEach((row, index) => {
    const item = row.kind === "entry" ? row.item : undefined;
    if (row.kind === "news" || (item && (startsTurn(item) || endsTurn(item)))) {
      if (open) open.isFinished = true;
      open = isWrittenByPerson(item) ? { said: [], isFinished: false } : undefined;
      if (open) answers.push(open);
    } else if (open && item?.kind === "agent" && isSentence(item)) open.said.push({ item, index });
  });
  if (open) open.isFinished = isAtRest && !open.said.at(-1)?.item.streaming;
  return answers;
}

/** The last message of the last answer that names the thread of the card since it came up. */
export function lastAnswerFor(answers: readonly Answer[], card: CardPlace): Said | undefined {
  const link = `](thread:${card.thread})`;
  const until = card.isOpen ? Infinity : (card.told ?? 0);
  return answers
    .filter(({ isFinished }) => isFinished || !card.isOpen)
    .map(({ said }) => said.filter(({ item }) => item.seq <= until))
    .findLast((said) => said.some(({ item }) => item.time >= card.at && item.text.includes(link)))
    ?.at(-1);
}
