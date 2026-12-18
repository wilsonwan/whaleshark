import { PanelsTopLeft } from "lucide-react";
import { plainText } from "../git/paths";
import type { PageItem } from "../timeline/model";
import { fullTime, messageTime } from "../timeline/time";
import { Button } from "../ui/Button";
import { Revealed } from "../ui/Revealed";
import { usePageTabs } from "./PageProvider";

export const removedMessage = "This page was removed to make room.";

export function PageCard({ item, now }: { item: PageItem; now: number }) {
  const pages = usePageTabs();
  return (
    <div className="flex h-16 min-w-0 items-center gap-3 rounded-md border border-line bg-surface px-3">
      <PanelsTopLeft aria-hidden className="size-4 shrink-0" />
      <div className="min-w-0 flex-1">
        <div className="truncate font-medium">
          <Revealed text={item.title} />
        </div>
        <div className="truncate text-small text-muted">
          Page from agent ·{" "}
          <time dateTime={new Date(item.time).toISOString()} title={fullTime(item.time)}>
            {messageTime(item.time, now)}
          </time>
          {item.removed ? " · " + removedMessage : null}
        </div>
      </div>
      {!item.removed && (
        <Button
          aria-label={"Open page " + plainText(item.title)}
          disabled={!pages}
          onClick={() => pages?.show(item)}
        >
          Open
        </Button>
      )}
    </div>
  );
}
