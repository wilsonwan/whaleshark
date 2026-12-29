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
  /** The `seq` up to which it is finished. */
  finished: number;
}

const isWrittenByPerson = (item: TimelineItem | undefined) =>
  item?.kind === "user" &&
  !isNewsItem(item) &&
  item.automatic === undefined &&
  item.from === undefined;

/**
 * The answers among the rows. Up to `rested`, the turns have ended; after it, the last answer may
 * still go on.
 */
export function answersIn(rows: readonly TimelineRow[], rested: number): readonly Answer[] {
  const answers: Answer[] = [];
  let open: Answer | undefined;
  rows.forEach((row, index) => {
    const item = row.kind === "entry" ? row.item : undefined;
    if (row.kind === "news" || (item && (startsTurn(item) || endsTurn(item)))) {
      if (open) open.finished = Infinity;
      open = isWrittenByPerson(item) ? { said: [], finished: -1 } : undefined;
      if (open) answers.push(open);
    } else if (open && item?.kind === "agent" && isSentence(item)) open.said.push({ item, index });
  });
  const last = open?.said.findLast(({ item }) => item.seq <= rested);
  if (open && !last?.item.streaming) open.finished = rested;
  return answers;
}

/** The last message of the last answer that names the thread of the card since it came up. */
export function lastAnswerFor(answers: readonly Answer[], card: CardPlace): Said | undefined {
  const link = `](thread:${card.thread})`;
  const told = card.told ?? 0;
  return answers
    .map(({ said, finished }) =>
      said.filter(({ item }) => item.seq <= (card.isOpen ? finished : told)),
    )
    .findLast((said) => said.some(({ item }) => item.time >= card.at && item.text.includes(link)))
    ?.at(-1);
}
