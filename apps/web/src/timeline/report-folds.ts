import { readAwaySession, subagentWord } from "@whaleshark/protocol";
import { hasFailed, isWorkItem } from "./work";
import { splitId } from "../sessions";
import { validWatchId, type TimelineItem, type UserMessage } from "./model";
import type { PlacedRow } from "./card-places";
import { placeOf, type DisplayRow } from "./row-groups";

function background(item: UserMessage) {
  if (!item.turn || item.continuesTurn || item.forwarded || item.news || item.suggestion)
    return false;
  if (item.automatic === "watch") return !item.from && validWatchId(item.automaticId);
  if (item.automatic || !item.from || !item.text.startsWith('Subagent "')) return false;
  const sender = splitId(item.from.session)?.id ?? item.from.session;
  const away = readAwaySession(sender);
  const session = away?.session ?? sender;
  let text = item.text;
  if (away) {
    const marker = '" (' + session + ") ";
    const at = text.indexOf(marker);
    if (at < 0) return false;
    const after = at + marker.length;
    const rest = text.slice(after);
    if (rest.startsWith("on ")) {
      const end = rest.indexOf(" ended its turn: ");
      if (end <= 3 || /[\r\n]|is waiting for an answer/.test(rest.slice(0, end))) return false;
      text = text.slice(0, after) + rest.slice(end + 1);
    }
  }
  return !!session && subagentWord({ from: { session }, text })?.kind === "report";
}

export interface ReportFold {
  first: UserMessage;
  before: number;
  ids: string[];
}

function answer(items: readonly TimelineItem[], start: number, end: number) {
  let text = "";
  let final = false;
  for (let i = start + 1; i < end; i++) {
    const item = items[i]!;
    if (item.kind === "agent" && !item.streaming) {
      text += item.text;
      final ||= !!item.text.trim();
    } else if (
      (item.kind === "thinking" && !item.streaming) ||
      (item.kind === "tool" && item.status === "done" && isWorkItem(item) && !hasFailed(item))
    ) {
      final = false;
    } else return;
  }
  if (!final) return;
  let length = 0;
  for (const _point of text.trim()) if (++length > 200) return "long";
  return "short";
}

export function reportFolds(
  items: readonly TimelineItem[],
  unfinished: boolean,
  requestSeq?: number,
) {
  const folds: ReportFold[] = [];
  let previous: UserMessage | undefined;
  let fold: ReportFold | undefined;
  for (let i = 0; i < items.length;) {
    const start = i;
    const item = items[i++]!;
    while (i < items.length && items[i]!.kind !== "user") i++;
    const next = items[i];
    if (
      item.kind !== "user" ||
      !background(item) ||
      (next?.kind === "user" ? !next.turn || next.continuesTurn : unfinished) ||
      (requestSeq !== undefined && requestSeq >= item.seq && (!next || requestSeq < next.seq))
    ) {
      previous = undefined;
      continue;
    }
    const size = answer(items, start, i);
    if (size && previous) {
      if (!fold) {
        fold = { first: previous, before: item.seq, ids: [] };
        folds.push(fold);
      }
      fold.before = item.seq;
      fold.ids.push(previous.id);
    } else fold = undefined;
    previous = size === "short" ? item : undefined;
  }
  return folds;
}

export function withReports(
  rows: readonly PlacedRow[],
  folds: readonly ReportFold[],
  opened: ReadonlySet<string>,
): readonly DisplayRow[] {
  if (!folds.length) return rows;
  const shown: DisplayRow[] = [];
  let index = 0;
  let hidden = false;
  for (const row of rows) {
    const seq = placeOf(row);
    const fold = folds[index];
    if (fold && seq !== null) {
      if (seq >= fold.before) {
        hidden = false;
        index++;
      } else if (seq === fold.first.seq) {
        const id = fold.ids.find((id) => opened.has(id)) ?? fold.first.id;
        hidden = !opened.has(id);
        shown.push({ kind: "reports", seq, id, count: fold.ids.length, open: !hidden });
      }
    }
    if (!hidden) shown.push(row);
  }
  return shown;
}
