import { Fragment } from "react";
import { Revealed } from "../ui/Revealed";
import type { SearchLine } from "./source";

function Text({ text }: { text: string }) {
  if (!/(?!\t)\p{Cc}/u.test(text)) return <Revealed text={text} />;
  if (!text.includes("\t")) return <Revealed text={text} controls />;
  return text.split("\t").map((part, index) => (
    <Fragment key={index}>
      {index ? "\t" : null}
      <Revealed text={part} controls />
    </Fragment>
  ));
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
