import { findNames, namesOfThreads } from "@whaleshark/protocol";
import { type ReactNode, type RefObject, useLayoutEffect, useMemo, useRef } from "react";
import { SecretLock } from "../ui/SecretLock";
import { cx } from "../ui/classes";
import type { NamedByTitle } from "./thread-offers";

/**
  A soft tint behind the names of threads in a field. It lies under the field, which draws its own
  letters, so the caret, a selection and what an input method composes look as they always do.
*/
export function NamedWords({
  field,
  text,
  threads,
  className,
}: {
  field: RefObject<HTMLTextAreaElement | null>;
  text: string;
  threads: readonly NamedByTitle[];
  className: string;
}) {
  const names = useMemo(() => [...namesOfThreads(threads).keys()], [threads]);
  const places = useMemo(
    () =>
      [
        ...findNames(text, names),
        ...Array.from(text.matchAll(/🔒\$?[A-Za-z_][A-Za-z0-9_]{0,127}/gu), (match) => ({
          start: match.index,
          end: match.index + match[0].length,
        })),
      ].sort((a, b) => a.start - b.start),
    [text, names],
  );
  const layer = useRef<HTMLDivElement>(null);
  const isShown = places.length > 0;
  useLayoutEffect(() => {
    const element = field.current;
    if (!element || !isShown) return;
    const follow = () => {
      if (layer.current) layer.current.scrollTop = element.scrollTop;
    };
    follow();
    element.addEventListener("scroll", follow);
    return () => element.removeEventListener("scroll", follow);
  }, [field, isShown, text]);
  if (!isShown) return null;
  const parts: ReactNode[] = [];
  let from = 0;
  for (const { start, end } of places) {
    parts.push(
      text.slice(from, start),
      <span
        key={start}
        data-named-words
        className={cx(
          "rounded-mark box-decoration-clone",
          text.startsWith("🔒", start) ? "bg-green-500/25" : "bg-accent/20",
        )}
      >
        {text.startsWith("🔒", start) && <SecretLock />}
        {text.slice(start, end)}
      </span>,
    );
    from = end;
  }
  return (
    <div
      ref={layer}
      aria-hidden
      className={cx(
        "pointer-events-none absolute inset-0 overflow-y-auto wrap-break-word whitespace-pre-wrap text-transparent",
        className,
      )}
    >
      {parts}
      {text.slice(from) + "\n"}
    </div>
  );
}
