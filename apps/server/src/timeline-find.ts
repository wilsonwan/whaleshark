import {
  countOccurrences,
  errorCode,
  occurrences,
  timelineWords,
  type TimelineFetchResult,
  type TimelineFindResult,
  type Result,
} from "@whaleshark/protocol";
import { isStoredCodexMark } from "./codex-marks.ts";
import { MethodError } from "./method-error.ts";

const entities = new Map([
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["quot", '"'],
  ["apos", "'"],
  ["nbsp", " "],
]);

function staticText(html: string) {
  const words: string[] = [];
  const tag = /<!--[\s\S]*?(?:-->|$)|<\/?([a-z][\w:-]*)(?:"[^"]*"|'[^']*'|[^'">])*>|<![^>]*>/giu;
  let last = 0;
  for (let part = tag.exec(html); part; part = tag.exec(html)) {
    words.push(html.slice(last, part.index));
    const name = part[1]?.toLowerCase();
    if (
      name &&
      ["script", "style", "template", "head", "noscript"].includes(name) &&
      !part[0].startsWith("</")
    ) {
      const end = new RegExp("</" + name + "\\s*>", "ig");
      end.lastIndex = tag.lastIndex;
      tag.lastIndex = end.test(html) ? end.lastIndex : html.length;
    } else if (
      name &&
      !["span", "a", "b", "i", "u", "em", "strong", "code", "mark", "small"].includes(name)
    )
      words.push(" ");
    last = tag.lastIndex;
  }
  words.push(html.slice(last));
  return words
    .join("")
    .replace(/&(#(?:x[\da-f]+|\d+)|[a-z]+);/giu, (whole, key: string) => {
      if (!key.startsWith("#")) return entities.get(key) ?? whole;
      const value = Number(key.slice(1).replace(/^x/iu, "0x"));
      return value <= 0x10ffff ? String.fromCodePoint(value) : whole;
    })
    .replace(/\s+/gu, " ");
}

export function findTimelinePage(
  { items, older }: TimelineFetchResult,
  query: string,
  read: (page: string) => Result<"pages.read">,
): TimelineFindResult {
  const matches: TimelineFindResult["matches"] = [];
  for (const item of items) {
    if (item.kind === "agent" && isStoredCodexMark(item.author, item.text)) continue;
    let count = 0;
    if (item.kind === "page") {
      if (item.removed) continue;
      let visual: Result<"pages.read">;
      try {
        visual = read(item.page);
      } catch (error) {
        if (
          error instanceof MethodError &&
          (error.code === errorCode.pageRemoved || error.code === errorCode.notFound)
        )
          continue;
        throw error;
      }
      const { page, html } = visual;
      if (
        page.removed ||
        (page.version !== undefined && item.version !== undefined && page.version !== item.version)
      )
        continue;
      if (
        !occurrences(item.title, query).next().done ||
        !occurrences(staticText(html), query).next().done
      )
        count = 1;
    } else {
      for (const part of timelineWords(item)) count += countOccurrences(part, query);
    }
    if (count) matches.push({ item: item.id, seq: item.seq, rev: item.rev, count });
  }
  return { matches, ...(older && items.length > 0 && { before: items[0]!.seq }) };
}
