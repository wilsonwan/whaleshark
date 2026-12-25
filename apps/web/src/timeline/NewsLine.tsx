import type { MissionNews } from "@whaleshark/protocol";
import { ChevronRight } from "lucide-react";
import { useState, type ReactNode } from "react";
import { cx } from "../ui/classes";
import { Revealed } from "../ui/Revealed";
import { useKeepInPlace } from "../ui/keep-in-place";
import { newsWords } from "./news";

/** What a coordinator was told, in one line that opens. */
export function NewsLine({ news, children }: { news: MissionNews; children: () => ReactNode }) {
  const [open, setOpen] = useState(false);
  const keep = useKeepInPlace();
  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        data-news=""
        onClick={() => keep(() => setOpen(!open))}
        className="-mx-1.5 flex min-h-7 w-fit max-w-full min-w-0 items-center gap-2 rounded-row px-1.5 text-left text-small text-muted hover:bg-hover hover:text-primary"
      >
        <span className="min-w-0 truncate">{newsWords(news)}</span>
        <ChevronRight
          aria-hidden
          className={cx("size-3.5 shrink-0 transition-[rotate]", open && "rotate-90")}
        />
      </button>
      {open && children()}
    </>
  );
}

/** What the sessions reported, as the coordinator got it. */
export function NewsText({ text }: { text: string }) {
  return (
    <p className="border-l border-line pl-3 text-small whitespace-pre-wrap text-muted wrap-anywhere">
      <Revealed text={text} controls />
    </p>
  );
}
