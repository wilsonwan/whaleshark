import type { NewsFile } from "@whaleshark/protocol";
import { memo, useContext, useId, useRef, useState } from "react";
import { plainText } from "../git";
import { cx } from "../ui/classes";
import { useKeepInPlace } from "../ui/keep-in-place";
import { Revealed } from "../ui/Revealed";
import { ChatThreadsContext, useThread } from "./chat-threads";
import { KindSign } from "./FileSign";
import { nameOf } from "./library-view";
import { amount, kindName } from "./library-words";
import { ThreadFileLook } from "./ThreadFileLook";

/** A file that a thread made or changed, with what the thread was called when that was told. */
export interface MadeFile {
  file: NewsFile;
  title: string;
}

const mostShown = 4;
const endLength = 9;

const moreFiles = (count: number) => `${count} more ${count === 1 ? "file" : "files"}`;

/** The files that came out of threads, below the message that tells of it. */
export const MadeFiles = memo(function MadeFiles({
  files,
  more,
}: {
  files: readonly MadeFile[];
  /** How many more there were than those in `files`. */
  more: number;
}) {
  const [isOpen, setOpen] = useState(false);
  const keepInPlace = useKeepInPlace();
  const list = useId();
  const hidden = Math.max(0, files.length - mostShown) + more;
  const hasSeveral = new Set(files.map(({ file }) => file.thread)).size > 1;
  return (
    <div className="flex min-w-0 flex-col items-start gap-1.5 pt-1">
      <div
        id={list}
        role="group"
        aria-label="Files from this result"
        className="flex w-full min-w-0 flex-wrap gap-2"
      >
        {(isOpen ? files : files.slice(0, mostShown)).map((made) => (
          <FileCard
            key={JSON.stringify([made.file.session, made.file.path])}
            made={made}
            namesThread={hasSeveral}
          />
        ))}
      </div>
      {isOpen && more > 0 && (
        <p className="text-small text-muted">
          {more === 1
            ? "1 more file was changed. It is in the threads."
            : `${more} more files were changed. They are in the threads.`}
        </p>
      )}
      {hidden > 0 && (
        <button
          type="button"
          aria-expanded={isOpen}
          aria-controls={list}
          onClick={() => keepInPlace(() => setOpen(!isOpen))}
          className="-mx-1.5 min-h-7 rounded-row px-1.5 text-left text-small text-muted hover:bg-hover hover:text-primary"
        >
          {isOpen ? "Show fewer files" : `Show ${moreFiles(hidden)}`}
        </button>
      )}
    </div>
  );
});

const letters = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** Cuts the middle of a name that is too long, so that its ending is always there. */
function WholeEnding({ name }: { name: string }) {
  const all = [...letters.segment(name)];
  const at = all[all.length - endLength]?.index ?? 0;
  return (
    <bdi className="flex min-w-0 whitespace-pre">
      {at > 0 && (
        <span className="min-w-0 truncate whitespace-pre">
          <Revealed text={name.slice(0, at)} controls />
        </span>
      )}
      <span className="shrink-0">
        <Revealed text={name.slice(at)} controls />
      </span>
    </bdi>
  );
}

const inSentence = (words: string) =>
  words.replace(/^[A-Z](?=[a-z])/, (letter) => letter.toLowerCase());

function FileCard({
  made: { file, title },
  namesThread,
}: {
  made: MadeFile;
  namesThread: boolean;
}) {
  const chat = useContext(ChatThreadsContext);
  const current = useThread(file.thread)?.title ?? title;
  const button = useRef<HTMLButtonElement>(null);
  const [isLookOpen, setLookOpen] = useState(false);
  const name = nameOf(file.path);
  const entry = { kind: "file", path: file.path, mediaType: file.mediaType };
  const isChanged = file.change !== "added";
  const kind = kindName(entry);
  const facts = [isChanged && "Changed", kind, amount(file.size)].filter(Boolean);
  const spoken = [
    `Open ${plainText(name)}`,
    isChanged && "changed",
    inSentence(kind),
    amount(file.size),
    current && `from ${plainText(current)}`,
  ].filter(Boolean);
  return (
    <>
      <button
        ref={button}
        type="button"
        data-made-file={file.path}
        aria-label={spoken.join(", ")}
        disabled={!chat}
        onClick={() => setLookOpen(true)}
        className={cx(
          "flex h-14 w-56 max-w-full min-w-0 items-center gap-2.5 rounded-card border border-line px-3 text-left",
          "transition-colors hover:bg-hover",
        )}
      >
        <span className="shrink-0 text-muted [&_svg]:size-5 [&_svg]:stroke-[1.5]">
          <KindSign entry={entry} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <WholeEnding name={name} />
          <span className="flex min-w-0 text-small whitespace-pre text-muted">
            <span className="min-w-0 truncate">{facts.join(" · ")}</span>
            {namesThread && current && (
              <span className="min-w-0 shrink-[9999] overflow-hidden text-ellipsis">
                {" · "}
                <bdi>
                  <Revealed text={current} controls />
                </bdi>
              </span>
            )}
          </span>
        </span>
      </button>
      {isLookOpen && chat && (
        <ThreadFileLook
          chat={chat}
          file={file}
          opener={() => button.current}
          onClose={() => setLookOpen(false)}
        />
      )}
    </>
  );
}
