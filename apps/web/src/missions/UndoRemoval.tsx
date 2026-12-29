import type { MissionLibraryEntry } from "@whaleshark/protocol";
import { useState } from "react";
import { useUndoTime } from "../composer";
import { Button } from "../ui/Button";
import { Revealed } from "../ui/Revealed";
import { nameOf } from "./library-view";
import { fileCount } from "./library-words";
import { Failure } from "./rows";

export const undoRemovalTime = 8000;

/** Says what was removed a moment ago, with Undo for a short time. */
export function UndoRemoval({
  entry,
  files,
  undo,
  onEnd,
}: {
  entry: MissionLibraryEntry;
  /** How many files went with a folder. */
  files: number;
  /** Resolves to why it was not brought back, or to an empty text. */
  undo: () => Promise<string>;
  onEnd: () => void;
}) {
  const [isPointed, setPointed] = useState(false);
  const [isFocused, setFocused] = useState(false);
  const [problem, setProblem] = useState("");
  const [isBusy, setBusy] = useState(false);
  useUndoTime(isPointed || isFocused || isBusy, onEnd, undoRemovalTime);
  return (
    <div
      className="floating-layer flex min-w-0 flex-col gap-1 self-center rounded-card py-1.5 pr-1.5 pl-3.5 text-small"
      onPointerEnter={() => setPointed(true)}
      onPointerLeave={() => setPointed(false)}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
    >
      <div className="flex min-w-0 items-center gap-3">
        <p role="status" className="line-clamp-2 min-w-0 wrap-anywhere">
          Removed “
          <bdi>
            <Revealed text={nameOf(entry.path)} />
          </bdi>
          ”{entry.kind === "folder" && ` with ${fileCount(files)}`}.
        </p>
        <Button
          size="small"
          disabled={isBusy}
          focusableWhenDisabled
          className="shrink-0"
          onClick={() => {
            setBusy(true);
            void undo().then((words) => {
              setProblem(words);
              setBusy(false);
            });
          }}
        >
          Undo
        </Button>
      </div>
      <Failure>{problem}</Failure>
    </div>
  );
}
