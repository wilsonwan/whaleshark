import { Info } from "lucide-react";
import { useState } from "react";
import { cx } from "../ui/classes";
import { IconButton } from "../ui/IconButton";
import { Popover } from "../ui/Popover";
import type { Library } from "./library-store";
import { amount } from "./library-words";

const nearlyFull = 0.9;

/** How much of the room for the files of the project is used. */
export function RoomLine({ list: { entries, bytes, limits } }: { list: Library }) {
  const [open, setOpen] = useState(false);
  const files = entries.filter(({ kind }) => kind === "file").length;
  const isNearBytes = bytes >= limits.bytes * nearlyFull;
  const isNearFiles = files >= limits.files * nearlyFull;
  const isNear = isNearBytes || isNearFiles;
  const share = isNearFiles && !isNearBytes ? files / limits.files : bytes / limits.bytes;
  const room = `${amount(bytes)} of ${amount(limits.bytes)} used`;
  const count = `${files} of ${limits.files} files`;
  const words = isNearBytes && isNearFiles ? `${room}, ${count}` : isNearFiles ? count : room;
  return (
    <div className="flex min-w-0 items-center gap-2.5 text-small">
      <span className={cx("min-w-0 tabular-nums", isNear ? "text-appr-badge-fg" : "text-muted")}>
        {words}
        {isNear && ". Nearly full"}
      </span>
      <span
        aria-hidden
        className="h-1 max-w-48 min-w-8 flex-1 overflow-hidden rounded-full bg-line-strong"
      >
        <span
          data-room={isNear ? "warning" : "normal"}
          className={cx("block h-full rounded-full", isNear ? "bg-appr-badge-fg" : "bg-muted")}
          style={{ width: `${Math.min(1, share) * 100}%` }}
        />
      </span>
      <Popover
        label="Room for files"
        open={open}
        onOpenChange={setOpen}
        trigger={<IconButton label="Room for files" icon={<Info />} className="ml-auto" />}
      >
        <ul className="flex flex-col gap-1.5 text-small">
          <li>
            {files} of at most {limits.files} files.
          </li>
          <li>{room}.</li>
          <li>One file can have at most {amount(limits.fileBytes)}.</li>
          <li>Files that were removed or replaced do not count.</li>
        </ul>
      </Popover>
    </div>
  );
}
