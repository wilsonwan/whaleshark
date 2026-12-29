import { UpdateAfter } from "../connection";
import { connectionId, useConnection } from "../sessions";
import { Button } from "../ui/Button";
import { Progress } from "../ui/Progress";
import { fileSize, type OpenFile } from "./document";
import { failureText } from "./failure";
import type { FilesStore } from "./store";

const sentence = (text: string) => (/[.!?…]$/.test(text) ? text : `${text}.`);

/** What is said of a large file, without how far its loading is. */
function wordsOf(file: OpenFile) {
  const size = fileSize(file.size);
  const held = fileSize(file.held);
  if (file.failure) return `${sentence(failureText(file.failure))} ${held} of ${size} are loaded.`;
  switch (file.rest) {
    case "untouched":
      return `Large file: ${size}. Only the first ${fileSize(file.beginning)} are shown.`;
    case "loading":
      return `Loading ${fileSize(file.reach)}`;
    case "loaded":
      return `${size}, ${file.lines.toLocaleString("en-GB")} ${file.lines === 1 ? "line" : "lines"}`;
    case "full":
      return `The first ${held} of ${size} are shown. More does not fit here.`;
    case "not-text":
      return `Stopped at ${held} of ${size}. What follows is not text.`;
    default:
      return `Stopped at ${held} of ${size}.`;
  }
}

/** Says how large a file is, and loads all of it when asked. */
export function LoadBar({
  file,
  store,
  isEndInSight,
}: {
  file: OpenFile;
  store: FilesStore;
  isEndInSight: boolean;
}) {
  const isConnected = connectionId(useConnection()) !== null;
  const words = wordsOf(file);
  const isLoading = file.rest === "loading";
  const progress = `${fileSize(file.held)} of ${fileSize(file.reach)}`;
  const isDone = file.rest === "loaded" || file.rest === "full" || file.rest === "not-text";
  const button = file.failure
    ? { label: "Try again", act: () => store.retry(), needsConnection: true }
    : isDone
      ? isEndInSight
        ? { label: "First line", act: () => store.toStart() }
        : { label: "Last line", act: () => store.toEnd() }
      : isLoading
        ? { label: "Stop", act: () => store.stop() }
        : file.canLoad
          ? {
              label:
                file.rest === "stopped"
                  ? "Load the rest"
                  : file.reach < file.size
                    ? `Load ${fileSize(file.reach)}`
                    : "Load all",
              act: () => store.load(),
              needsConnection: true,
            }
          : undefined;
  const isOff = !!button?.needsConnection && !isConnected;
  return (
    <div
      role="group"
      aria-label="Large file"
      data-file-load={file.failure ? "failed" : file.rest}
      className="relative flex flex-wrap items-center gap-x-3 gap-y-1 px-2 py-1.5"
    >
      <p role="status" className="sr-only">
        {words}
      </p>
      <p aria-hidden className="min-w-0 flex-[1_1_14rem] break-words tabular-nums">
        {isLoading && !file.failure ? `Loading: ${progress}` : words}
      </p>
      {isOff ? <span className="text-muted">Not connected</span> : null}
      {button ? (
        <Button size="small" disabled={isOff} focusableWhenDisabled onClick={button.act}>
          {button.label}
        </Button>
      ) : null}
      {file.failure ? <UpdateAfter failure={file.failure} updated={() => store.retry()} /> : null}
      {isLoading && !file.failure ? (
        <div className="absolute inset-x-2 bottom-0">
          <Progress
            aria-label="Loading the file"
            value={(100 * file.held) / file.reach}
            valueText={progress}
          />
        </div>
      ) : null}
    </div>
  );
}
