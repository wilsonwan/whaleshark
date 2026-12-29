import type { MissionLibraryEntry } from "@whaleshark/protocol";
import type { ReactNode } from "react";
import { dateTimeText } from "../sessions";
import { Dialog } from "../ui/Dialog";
import { Revealed } from "../ui/Revealed";
import { folderOf, isBelow, nameOf } from "./library-view";
import { amount, fileCount, kindName } from "./library-words";

/** What is known of a file or a folder. */
export function FileDetails({
  entry,
  entries,
  maker,
  onOpenThread,
  opener,
  onClose,
}: {
  entry: MissionLibraryEntry;
  entries: readonly MissionLibraryEntry[];
  /** Who added it. Undefined for the person. */
  maker: string | undefined;
  /** Opens the thread that added it. Undefined when the app does not know that. */
  onOpenThread: (() => void) | undefined;
  opener: () => HTMLElement | null;
  onClose: () => void;
}) {
  const isFolder = entry.kind === "folder";
  const inside = isFolder
    ? entries.filter(({ kind, path }) => kind === "file" && isBelow(path, entry.path))
    : [];
  const size = isFolder ? inside.reduce((sum, file) => sum + file.size, 0) : entry.size;
  const isThread = entry.thread !== null;
  return (
    <Dialog
      open
      title={<Words>{nameOf(entry.path)}</Words>}
      finalFocus={() => opener() ?? true}
      onOpenChange={(open) => !open && onClose()}
    >
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-2 pb-3">
        <Fact name="Kind">{kindName(entry)}</Fact>
        {isFolder && <Fact name="Files">{fileCount(inside.length)}</Fact>}
        <Fact name="Size">{amount(size)}</Fact>
        <Fact name="Folder">
          <Words>{folderOf(entry.path) || "All files"}</Words>
        </Fact>
        <Fact name="Added">{dateTimeText(entry.createdAt)}</Fact>
        <Fact name="By">
          {onOpenThread && maker ? (
            <button
              type="button"
              className="max-w-full rounded-mark text-left text-accent underline-offset-2 hover:underline"
              onClick={() => {
                onClose();
                onOpenThread();
              }}
            >
              <Words>{maker}</Words>
            </button>
          ) : (
            <Words>{maker ?? "You"}</Words>
          )}
          {isThread && <span className="text-muted"> (thread)</span>}
        </Fact>
      </dl>
    </Dialog>
  );
}

function Fact({ name, children }: { name: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-muted">{name}</dt>
      <dd className="min-w-0 wrap-anywhere">{children}</dd>
    </>
  );
}

const Words = ({ children }: { children: string }) => (
  <bdi>
    <Revealed text={children} />
  </bdi>
);
