import { X } from "lucide-react";
import { useState, type RefObject } from "react";
import { Dialog } from "../ui/Dialog";
import { IconButton } from "../ui/IconButton";
import { Revealed } from "../ui/Revealed";
import type { SavedMessage } from "./draft-store";
import { nameOfExcerpts } from "./excerpts";
import type { Draft } from "./drafts";
import { RemovedRow } from "./WaitingRow";

export function KeptMessages({
  draft,
  open,
  onOpenChange,
  box,
}: {
  draft: Draft;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  box: RefObject<HTMLElement | null>;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Kept messages" finalFocus={box}>
      <MessageList draft={draft} close={() => onOpenChange(false)} />
    </Dialog>
  );
}

/** What names a kept message: its first line, or a quote or file where it has no text. */
export const firstLine = ({ text, excerpts, files }: SavedMessage) =>
  (text.trim() || nameOfExcerpts(excerpts) || files?.[0]?.file.name || "Message")
    .split(/\r?\n/u)[0]!
    .slice(0, 200);

function MessageList({ draft, close }: { draft: Draft; close: () => void }) {
  const [removed, setRemoved] = useState<readonly SavedMessage[]>([]);
  const rows = [...draft.read().kept, ...removed].sort((a, b) => b.at - a.at);
  const drop = (row: SavedMessage) => setRemoved((all) => all.filter((one) => one !== row));
  return (
    <ul aria-label="Kept messages" className="-mx-2 flex max-h-96 flex-col overflow-y-auto">
      {rows.map((row) => {
        if (removed.includes(row))
          return (
            <RemovedRow
              key={row.at}
              className="px-2"
              onUndo={() => {
                if (draft.restoreKept(row)) drop(row);
                else close();
              }}
              onEnd={() => {
                drop(row);
                if (rows.length === 1) close();
              }}
            />
          );
        const count = row.files?.length ?? 0;
        const name = firstLine(row);
        return (
          <li
            key={row.at}
            className="group flex shrink-0 items-center gap-1 rounded-row pr-1 hover:bg-hover"
          >
            <button
              type="button"
              className="flex min-w-0 flex-1 flex-col gap-0.5 rounded-row px-2 py-1.5 text-left outline-offset-[-2px]"
              onClick={() => {
                close();
                draft.exchange(row);
              }}
            >
              <span className="line-clamp-2 w-full wrap-anywhere text-ui text-primary">
                <Revealed text={name} />
              </span>
              <span className="w-full truncate text-small text-muted">
                {count > 0 && (count === 1 ? "1 file · " : `${count} files · `)}
                {new Date(row.at).toLocaleString(undefined, {
                  dateStyle: "short",
                  timeStyle: "short",
                })}
              </span>
            </button>
            <IconButton
              label={`Remove ${name}`}
              icon={<X />}
              onClick={() => {
                if (draft.removeKept(row)) setRemoved((all) => [...all, row]);
                else close();
              }}
            />
          </li>
        );
      })}
    </ul>
  );
}
