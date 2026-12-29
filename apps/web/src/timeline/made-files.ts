import type { NewsFile } from "@whaleshark/protocol";
import type { MadeFile } from "../missions";
import type { TimelineItem } from "./model";
import { beginsTurn, endsTurn, isNewsItem, isSentence } from "./thread-notes";
import type { TimelineRow } from "./work";

/** The files behind the message that tells what came out of threads. */
export interface MadeFilesRow {
  kind: "made";
  /** The id of the message that they stand under. */
  message: string;
  seq: number;
  files: readonly MadeFile[];
  /** How many more there were that the news does not name. */
  more: number;
}

/** The files by the id of the message that they stand under. */
export type MadePlaces = ReadonlyMap<string, MadeFilesRow>;

const none: MadePlaces = new Map();
const keyOf = ({ session, path }: NewsFile) => JSON.stringify([session, path]);

/**
 * Where the files stand that threads made. `isEnded` says whether a turn has ended whose end is not
 * in the items, from the last message in it: a turn that ended well has no item for that.
 */
export function madeFiles(
  items: readonly TimelineItem[],
  isEnded: (message: TimelineItem) => boolean,
): MadePlaces {
  if (!items.some((item) => isNewsItem(item) && item.news.files)) return none;
  const made = new Map<string, MadeFilesRow>();
  let waiting = new Map<string, MadeFile>();
  let more = 0;
  /** What the running turn is told of beside the files. Null for one without news. */
  let turn: { more: number } | null = null;
  let message: TimelineItem | undefined;

  function end(isWell: boolean) {
    if (turn && isWell) more += turn.more;
    if (turn && isWell && message) {
      const { id, seq } = message;
      if (waiting.size)
        made.set(id, { kind: "made", message: id, seq, files: [...waiting.values()], more });
      waiting = new Map();
      more = 0;
    }
    turn = null;
    message = undefined;
  }

  for (const item of items) {
    if (endsTurn(item)) end(item.kind !== "turn-end");
    else if (beginsTurn(item)) {
      end(true);
      if (!isNewsItem(item)) continue;
      const { files = [], moreFiles = 0, threads = [] } = item.news;
      turn = { more: moreFiles };
      for (const file of files) {
        const title = threads.find(({ id }) => id === file.thread)?.title ?? "";
        waiting.set(keyOf(file), { file, title });
      }
    } else if (isSentence(item)) message = item;
  }
  if (message && isEnded(message)) end(true);
  return made;
}

/** Reads where the files stand each time the conversation changes. */
export function createMadeReader() {
  let rested = -1;
  return (
    items: readonly TimelineItem[],
    { isActive, hasNewer }: { isActive: boolean; hasNewer: boolean },
  ): MadePlaces => {
    if (!isActive && !hasNewer) rested = items.at(-1)?.seq ?? -1;
    // A turn that begins is known before its first item is here.
    return madeFiles(items, ({ seq }) => !hasNewer && seq <= rested);
  };
}

/** Puts the files below their messages. */
export function withMade(rows: readonly TimelineRow[], made: MadePlaces): readonly TimelineRow[] {
  if (!made.size) return rows;
  return rows.flatMap((row) => {
    const files = row.kind === "entry" ? made.get(row.item.id) : undefined;
    return files ? [row, files] : [row];
  });
}
