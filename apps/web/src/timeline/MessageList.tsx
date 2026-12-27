import { Popover } from "@base-ui/react/popover";
import { List } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "../ui/Button";
import { cut } from "../ui/cut";
import { MenuItem } from "../ui/Menu";
import { Revealed } from "../ui/Revealed";
import type { HeldTimeline } from "./merge";
import type { TimelineItem, UserMessage } from "./model";
import { messageTime } from "./time";
import { useEarlier } from "./use-feed";

export function PageError({
  retry,
  retryNewer,
}: {
  retry: (() => void) | null;
  retryNewer?: () => void;
}) {
  if (!retry && !retryNewer) return null;
  return (
    <div role="alert" className="flex items-center justify-between gap-2 px-2 py-1">
      <span className="text-muted">
        {retry ? "Could not load earlier messages." : "Could not load newer messages."}
      </span>
      <Button onClick={retry ?? retryNewer}>Try again</Button>
    </div>
  );
}

const step = 20;
const textLimit = 300;

/** The messages a person typed, newest first: not those of another session or of Whaleshark. */
export function ownMessages(items: readonly TimelineItem[]) {
  return items
    .filter(
      (item): item is UserMessage =>
        item.kind === "user" && !item.from && !item.automatic && !item.news,
    )
    .reverse();
}

const summary = ({ text, attachments }: UserMessage) =>
  cut(text.trim().replace(/\s+/g, " "), textLimit) ||
  attachments?.map((file) => file.name).join(", ") ||
  "Empty message";

interface MessageListProps {
  timeline: HeldTimeline;
  loading: boolean;
  loadOlder: () => void;
  now: number;
  onOpen: (seq: number) => void;
}

/** The item of the session menu that opens the list. */
export function MessageListItem({ onClick }: { onClick: () => void }) {
  return (
    <MenuItem icon={<List />} onClick={onClick}>
      Your messages
    </MenuItem>
  );
}

/** Your messages, below the session menu. */
export function MessageList({
  open,
  setOpen,
  ...props
}: MessageListProps & {
  open: boolean;
  setOpen: (open: boolean) => void;
}) {
  const place = useRef<HTMLSpanElement>(null);
  const menuButton = () =>
    place.current?.parentElement?.querySelector<HTMLElement>("[aria-haspopup=menu]");
  return (
    <Popover.Root open={open} onOpenChange={(next) => setOpen(next)}>
      <span ref={place} hidden />
      <Popover.Portal>
        <Popover.Positioner
          anchor={() => menuButton() ?? null}
          sideOffset={6}
          align="end"
          className="z-50"
        >
          <Popover.Popup
            finalFocus={() => menuButton() ?? true}
            aria-label="Your messages"
            className="floating-layer flex max-h-[min(60dvh,32rem)] w-88 max-w-[calc(100vw-2rem)] flex-col rounded-card p-1.5 text-small"
          >
            <Messages
              {...props}
              onOpen={(seq) => {
                setOpen(false);
                props.onOpen(seq);
              }}
            />
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

function Messages({ timeline, loading, loadOlder, now, onOpen }: MessageListProps) {
  const [wanted, setWanted] = useState(step);
  const messages = ownMessages(timeline.items);
  const wanting = messages.length < wanted;
  const { failed, retry } = useEarlier(timeline, loading, wanting, loadOlder);
  const more = timeline.hasOlder || messages.length > wanted;
  return (
    <>
      <h2 className="px-2 py-1 text-small text-muted">Your messages</h2>
      <ul className="flex min-h-0 flex-col overflow-y-auto">
        {messages.slice(0, wanted).map((message) => (
          <li key={message.id}>
            <button
              type="button"
              onClick={() => onOpen(message.seq)}
              className="flex w-full flex-col gap-0.5 rounded-row px-2 py-1.5 text-left outline-offset-[-2px] hover:bg-hover"
            >
              <span className="line-clamp-2 wrap-anywhere">
                <Revealed text={summary(message)} />
              </span>
              {message.time > 0 && (
                <span className="text-meta text-muted">{messageTime(message.time, now)}</span>
              )}
            </button>
          </li>
        ))}
      </ul>
      {failed ? (
        <PageError retry={retry} />
      ) : !timeline.loaded || (wanting && more) ? (
        <p role="status" className="px-2 py-1 text-muted">
          Loading earlier messages…
        </p>
      ) : more ? (
        <Button className="mt-1 self-center" onClick={() => setWanted(wanted + step)}>
          Show earlier messages
        </Button>
      ) : messages.length === 0 ? (
        <p className="px-2 py-1 text-muted">You have not sent a message yet</p>
      ) : null}
    </>
  );
}
