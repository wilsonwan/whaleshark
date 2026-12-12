import { CircleAlert, File, Image, LoaderCircle, X } from "lucide-react";
import { useId } from "react";
import { IconButton } from "../ui/IconButton";
import { Revealed } from "../ui/Revealed";
import { Tooltip } from "../ui/Tooltip";
import { sizeText } from "./attachments";
import type { Chip } from "./drafts";

function AttachmentChip({
  chip,
  remove,
  disabled,
}: {
  chip: Chip;
  remove?: (chip: Chip) => void;
  disabled?: boolean;
}) {
  const { file, state } = chip;
  const size = sizeText(file.size);
  const Kind = file.kind === "image" ? Image : File;
  const description = useId();
  return (
    <span
      role="group"
      aria-label={`${file.name}, ${size}, ${file.kind}, ${state}`}
      aria-describedby={state === "failed" ? description : undefined}
      className="inline-flex min-h-7 max-w-full min-w-0 items-center gap-1 rounded-md border border-line bg-surface-2 px-1.5 text-small"
    >
      <Kind aria-hidden className="size-3.5 shrink-0" />
      <span className="min-w-0 truncate">
        <Revealed text={file.name} />
      </span>
      <span className="shrink-0 text-muted">{size}</span>
      {state === "uploading" && (
        <LoaderCircle aria-hidden className="size-3.5 shrink-0 animate-spin" />
      )}
      {state === "failed" && (
        <>
          <span className="sr-only" id={description}>
            <Revealed text={chip.message} />
          </span>
          <Tooltip content={<Revealed text={chip.message} />}>
            <span role="img" aria-label="Upload failed" aria-describedby={description} tabIndex={0}>
              <CircleAlert aria-hidden className="size-3.5 text-error" />
            </span>
          </Tooltip>
        </>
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
  disabled,
}: {
  chips: readonly Chip[];
  remove?: (chip: Chip) => void;
  disabled?: boolean;
}) {
  return chips.length ? (
    <div className="flex max-h-36 flex-wrap gap-1 overflow-y-auto">
      {chips.map((chip, index) => (
        <AttachmentChip key={index} chip={chip} remove={remove} disabled={disabled} />
      ))}
    </div>
  ) : null;
}
