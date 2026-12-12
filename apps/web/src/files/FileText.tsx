import type { ReactNode } from "react";
import { Revealed, codePointName } from "../ui/Revealed";
import type { SearchLine } from "./source";

function Text({ text }: { text: string }) {
  const parts: ReactNode[] = [];
  let start = 0;
  for (const match of text.matchAll(/(?!\t)\p{Cc}/gu)) {
    if (match.index > start)
      parts.push(<Revealed key={start} text={text.slice(start, match.index)} />);
    parts.push(
      <span
        key={match.index}
        data-hidden-character={codePointName(match[0])}
        className="inline-block bg-surface-2 text-muted before:content-[attr(data-hidden-character)]"
      >
        {match[0]}
      </span>,
    );
    start = match.index + 1;
  }
  if (start === 0) return <Revealed text={text} />;
  return (
    <>
      {parts}
      <Revealed text={text.slice(start)} />
    </>
  );
}

export function FileText({ text, hit }: { text: string; hit?: SearchLine }) {
  if (!hit) return <Text text={text} />;
  const end = hit.column + (hit.length ?? 0);
  return (
    <>
      <Text text={text.slice(0, hit.column)} />
      <mark className="bg-btn-primary text-btn-primary-fg empty:border-l-2 empty:border-accent">
        <Text text={text.slice(hit.column, end)} />
      </mark>
      <Text text={text.slice(end)} />
    </>
  );
}
