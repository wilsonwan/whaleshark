import { MessageSquare, Quote, SquareTerminal, X } from "lucide-react";
import { IconButton } from "../ui/IconButton";
import { Revealed } from "../ui/Revealed";
import type { Excerpt, ExcerptKind } from "./excerpts";

const icons: Record<ExcerptKind, typeof Quote> = {
  quote: Quote,
  cited: Quote,
  comments: MessageSquare,
  terminal: SquareTerminal,
};

export function ExcerptChips({
  excerpts,
  remove,
  disabled,
}: {
  excerpts: readonly Excerpt[];
  remove: (excerpt: Excerpt) => void;
  disabled?: boolean;
}) {
  return excerpts.length ? (
    <div className="flex max-h-36 flex-wrap gap-1 overflow-y-auto">
      {excerpts.map((excerpt, index) => {
        const Icon = icons[excerpt.kind];
        return (
          <span
            key={index}
            role="group"
            aria-label={`Words from ${excerpt.source}`}
            className="inline-flex min-h-7 max-w-full min-w-0 items-center gap-1.5 rounded-row border border-line bg-fill-strong pl-2 text-small"
          >
            <Icon aria-hidden className="size-3.5 shrink-0 text-muted" />
            <span className="max-w-96 min-w-0 truncate">
              {excerpt.kind === "cited" && (
                <span className="text-muted">
                  <Revealed text={excerpt.source} /> ·{" "}
                </span>
              )}
              <Revealed text={excerpt.text} />
            </span>
            <IconButton
              label="Remove these words"
              icon={<X />}
              disabled={disabled}
              onClick={() => remove(excerpt)}
            />
          </span>
        );
      })}
    </div>
  ) : null;
}
