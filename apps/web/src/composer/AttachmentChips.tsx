import { mediaTypeFor } from "@whaleshark/protocol";
import { isPdf, PdfAttachment } from "../files";
import { MediaFile, SentAttachment } from "../sessions";
import { Button as BaseButton } from "@base-ui/react/button";
import { Dialog } from "../ui/Dialog";
import { Button } from "../ui/Button";
import { CircleAlert, File, Image, LoaderCircle, RotateCw, X } from "lucide-react";
import { useId, useState } from "react";
import { lengthText } from "../dictation/wav";
import { IconButton } from "../ui/IconButton";
import { Revealed } from "../ui/Revealed";
import { Tooltip } from "../ui/Tooltip";
import { sizeText } from "./attachments";
import type { Chip } from "./drafts";
import { PagePicture } from "./PagePicture";
import { chipLength, Levels, PlayButton } from "./RecordingParts";

const iconLabels: Partial<Record<Chip["state"], string>> = {
  failed: "Upload failed",
  gone: "No longer on the server",
};

function AttachmentChip({
  sent,
  chip,
  remove,
  retry,
  putIn,
  disabled,
}: {
  sent: boolean;
  chip: Chip;
  putIn?: (chip: Chip) => void;
  remove?: (chip: Chip) => void;
  retry?: (chip: Chip) => void;
  disabled?: boolean;
}) {
  const { file, state } = chip;
  const recording = file.kind === "audio";
  const length = chipLength(chip);
  const [open, setOpen] = useState(false);
  const paste = chip.paste;
  const name = paste ? "Pasted text" : (file.note?.split("\n", 1)[0] ?? file.name);
  const size = paste
    ? paste.lines === 1
      ? "1 line"
      : `${paste.lines} lines`
    : recording && length !== undefined
      ? lengthText(length)
      : sizeText(file.size);
  const Kind = file.kind === "image" ? Image : File;
  const description = useId();
  const [playFailure, setPlayFailure] = useState<string>();
  const message = state === "failed" || state === "gone" ? chip.message : playFailure;
  const regular = (
    <span
      role="group"
      aria-label={`${name}, ${size}, ${recording ? "recording" : file.kind}, ${state === "gone" ? "no longer on the server" : state}`}
      aria-describedby={message ? description : undefined}
      className="inline-flex min-h-7 max-w-full min-w-0 items-center gap-1 rounded-row border border-line bg-fill-strong px-1.5 text-small"
    >
      {paste ? (
        <>
          <BaseButton
            className="flex min-w-0 cursor-pointer items-center gap-1"
            onClick={() => setOpen(true)}
          >
            <File aria-hidden className="size-3.5 shrink-0" />
            <span className="truncate">{name}</span>
          </BaseButton>
          <Dialog
            open={open}
            onOpenChange={setOpen}
            title={name}
            description={size}
            footer={
              putIn && (
                <Button
                  disabled={disabled}
                  onClick={() => {
                    setOpen(false);
                    putIn(chip);
                  }}
                >
                  Put in the message
                </Button>
              )
            }
          >
            <pre className="font-code text-code wrap-anywhere whitespace-pre-wrap">
              <Revealed text={paste.text} />
            </pre>
          </Dialog>
        </>
      ) : file.note && file.kind === "image" ? (
        <>
          <BaseButton
            className="flex min-w-0 cursor-pointer items-center gap-1"
            onClick={() => setOpen(true)}
          >
            <Image aria-hidden className="size-3.5 shrink-0" />
            <span className="truncate">
              <Revealed text={name} />
            </span>
          </BaseButton>
          {open && <PagePicture chip={chip} close={() => setOpen(false)} />}
        </>
      ) : recording ? (
        <>
          <PlayButton chip={chip} onFailure={setPlayFailure} />
          {chip.clip && <Levels levels={chip.clip.levels} />}
        </>
      ) : (
        <>
          <Kind aria-hidden className="size-3.5 shrink-0" />
          <span className={`min-w-0 truncate ${state === "gone" ? "text-muted line-through" : ""}`}>
            <Revealed text={name} />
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
      {((state === "failed" && (chip.clip || paste)) || (state === "gone" && paste)) && (
        <IconButton
          label="Try again"
          icon={<RotateCw />}
          disabled={disabled || !retry}
          onClick={() => retry?.(chip)}
        />
      )}
      {remove && (
        <IconButton
          label={`Remove ${name}`}
          tooltip={
            <>
              Remove <Revealed text={name} />
            </>
          }
          icon={<X />}
          disabled={disabled}
          onClick={() => remove(chip)}
        />
      )}
    </span>
  );
  if (chip.state !== "ready") return regular;
  const pdf = !remove && file.kind === "file" && !paste && isPdf(file.name);
  if (pdf || file.kind !== "file" || paste || !mediaTypeFor(name)) {
    const content = pdf ? (
      <PdfAttachment key={chip.file.id} id={chip.file.id} name={file.name} size={file.size}>
        {regular}
      </PdfAttachment>
    ) : (
      regular
    );
    return sent ? (
      <SentAttachment id={chip.file.id} name={file.name}>
        {content}
      </SentAttachment>
    ) : (
      content
    );
  }
  return (
    <MediaFile
      draft={!sent}
      name={sent ? file.name : name}
      attachment={chip.file.id}
      otherwise={regular}
    >
      <span className="flex min-w-0 items-center gap-1">
        <span className="min-w-0 flex-1 truncate">
          <Revealed text={name} />
        </span>
        <span className="text-muted">{size}</span>
        {remove && (
          <IconButton
            label={`Remove ${name}`}
            icon={<X />}
            disabled={disabled}
            onClick={() => remove(chip)}
          />
        )}
      </span>
    </MediaFile>
  );
}

export function AttachmentChips({
  sent = false,
  chips,
  remove,
  retry,
  putIn,
  disabled,
}: {
  sent?: boolean;
  chips: readonly Chip[];
  putIn?: (chip: Chip) => void;
  remove?: (chip: Chip) => void;
  retry?: (chip: Chip) => void;
  disabled?: boolean;
}) {
  return chips.length ? (
    <div
      className={
        remove || !chips.some((chip) => mediaTypeFor(chip.file.name))
          ? "flex max-h-36 flex-wrap gap-1 overflow-y-auto"
          : "flex flex-wrap gap-1"
      }
    >
      {chips.map((chip, index) => (
        <AttachmentChip
          sent={sent}
          key={
            chip.clip?.id ??
            (chip.file.kind === "audio" && "id" in chip.file
              ? chip.file.id
              : (chip.paste?.id ?? index))
          }
          chip={chip}
          putIn={putIn}
          remove={remove}
          retry={retry}
          disabled={disabled}
        />
      ))}
    </div>
  ) : null;
}
