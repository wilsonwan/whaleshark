import type { ComponentProps, ReactElement } from "react";
import { Markdown, PlainText } from "../markdown";
import { cx } from "../ui/classes";

const fence = /^ {0,3}(`{3,}(?!.*`)|~{3,})/;
const review = /^.+, (?:removed )?lines \d+–\d+\n> /m;
const source = /^From .+:$/;

/** The text cut before each quote and after it. The line that names its source stays with a quote. */
export function cutQuotes(text: string) {
  const parts: { text: string; isQuote: boolean }[] = [];
  const lines = text.split("\n");
  let from = 0;
  const cut = (to: number, isQuote: boolean) => {
    const part = lines.slice(from, to).join("\n");
    if (part.trim()) parts.push({ text: part, isQuote });
    from = to;
  };
  let open: string | undefined;
  for (let at = 0; at < lines.length; at++) {
    const mark = fence.exec(lines[at]!)?.[1];
    if (open) {
      if (mark?.startsWith(open) && lines[at]!.trim() === mark) open = undefined;
      continue;
    }
    open = mark;
    if (!lines[at]!.startsWith(">") || lines[at - 1]?.trim()) continue;
    let end = at;
    while (lines[end]?.startsWith(">")) end++;
    if (!lines[end]?.trim()) {
      const named = lines[at - 1] === "" && source.test(lines[at - 2] ?? "");
      const isAlone = named && !lines[at - 3]?.trim();
      cut(isAlone ? at - 2 : at, false);
      cut(end, true);
    }
    at = end - 1;
  }
  cut(lines.length, false);
  return parts;
}

/**
  The words of a sent message and its quotes, in their order. What stands right below a quote is
  close to it, so that it is plain which quote it is about.
*/
export function SentParts({
  parts,
  ...named
}: { parts: readonly (string | ReactElement)[] } & Pick<
  ComponentProps<typeof Markdown>,
  "names" | "ThreadLink"
>) {
  const drawn = parts.flatMap((part) =>
    typeof part === "string"
      ? cutQuotes(part).map(({ text, isQuote }) => ({
          isQuote,
          content: review.test(text) ? (
            <p className="whitespace-pre-wrap">
              <PlainText text={text} />
            </p>
          ) : (
            <Markdown text={text} breaks secretMarks {...named} />
          ),
        }))
      : { isQuote: true, content: part },
  );
  return (
    <div className="flex min-w-0 flex-col text-prose wrap-anywhere">
      {drawn.map(({ isQuote, content }, index) => (
        <div
          key={index}
          className={cx("flex min-w-0 flex-col", index > 0 && (isQuote ? "mt-3" : "mt-1"))}
        >
          {content}
        </div>
      ))}
    </div>
  );
}
