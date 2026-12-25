import { CircleAlert, File, Image, LoaderCircle, RotateCw, X } from "lucide-react";
import { useId, useState } from "react";
import { lengthText } from "../dictation/wav";
import { IconButton } from "../ui/IconButton";
import { Revealed } from "../ui/Revealed";
import { Tooltip } from "../ui/Tooltip";
import { sizeText } from "./attachments";
import type { Chip } from "./drafts";
import { chipLength, Levels, PlayButton } from "./RecordingParts";

const iconLabels: Partial<Record<Chip["state"], string>> = {
  failed: "Upload failed",
  gone: "No longer on the server",
};

function AttachmentChip({
  chip,
  remove,
  retry,
  disabled,
}: {
  chip: Chip;
  remove?: (chip: Chip) => void;
  retry?: (chip: Chip) => void;
  disabled?: boolean;
}) {
  const { file, state } = chip;
  const recording = file.kind === "audio";
  const length = chipLength(chip);
  const size = recording && length !== undefined ? lengthText(length) : sizeText(file.size);
  const Kind = file.kind === "image" ? Image : File;
  const description = useId();
  const [playFailure, setPlayFailure] = useState<string>();
  const message = state === "failed" || state === "gone" ? chip.message : playFailure;
  return (
    <span
      role="group"
      aria-label={`${file.name}, ${size}, ${recording ? "recording" : file.kind}, ${state === "gone" ? "no longer on the server" : state}`}
      aria-describedby={message ? description : undefined}
      className="inline-flex min-h-7 max-w-full min-w-0 items-center gap-1 rounded-row border border-line bg-fill-strong px-1.5 text-small"
    >
      {recording ? (
        <>
          <PlayButton chip={chip} onFailure={setPlayFailure} />
          {chip.clip && <Levels levels={chip.clip.levels} />}
        </>
      ) : (
        <>
          <Kind aria-hidden className="size-3.5 shrink-0" />
          <span className={`min-w-0 truncate ${state === "gone" ? "text-muted line-through" : ""}`}>
            <Revealed text={file.name} />
          </span>
        </>
      )}
      <span className="shrink-0 text-muted tabular-nums">{size}</span>
      {state === "uploading" && (
        <LoaderCircle aria-hidden className="size-3.5 shrink-0 animate-spin" />
      )}
      {message && (
        <>
          <span className="sr-only" id={description}>
            <Revealed text={message} />
          </span>
          <Tooltip content={<Revealed text={message} />}>
            <span
              role="img"
              aria-label={iconLabels[state] ?? "Playback failed"}
              aria-describedby={description}
              tabIndex={0}
            >
              <CircleAlert aria-hidden className="size-3.5 text-error" />
            </span>
          </Tooltip>
        </>
      )}
      {state === "failed" && chip.clip && (
        <IconButton
          label="Try again"
          icon={<RotateCw />}
          disabled={disabled || !retry}
          onClick={() => retry?.(chip)}
        />
      )}
      {remove && (
        <IconButton
          label={`Remove ${file.name}`}
          tooltip={
            <>
              Remove <Revealed text={file.name} />
            </>
          }
          icon={<X />}
          disabled={disabled}
          onClick={() => remove(chip)}
        />
      )}
    </span>
  );
}

export function AttachmentChips({
  chips,
  remove,
  retry,
  disabled,
}: {
  chips: readonly Chip[];
  remove?: (chip: Chip) => void;
  retry?: (chip: Chip) => void;
  disabled?: boolean;
}) {
  return chips.length ? (
    <div className="flex max-h-36 flex-wrap gap-1 overflow-y-auto">
      {chips.map((chip, index) => (
        <AttachmentChip key={index} chip={chip} remove={remove} retry={retry} disabled={disabled} />
      ))}
    </div>
  ) : null;
}
