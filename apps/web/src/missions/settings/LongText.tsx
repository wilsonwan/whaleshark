import { useLayoutEffect, useRef, type KeyboardEvent, type MouseEvent } from "react";
import { Button } from "../../ui/Button";
import { cx, fieldLook } from "../../ui/classes";
import { Failure } from "../rows";
import { ChangedElsewhere } from "./ChangedElsewhere";
import { useSettings } from "./context";
import { tooLong, type SaveOutcome } from "./drafts";
import type { ProjectSettingsPlace } from "./open";
import { useDraft } from "./use-draft";

const asIs = (text: string) => text;

/** A text that is written in the dialog and saved by itself. */
export function LongText({
  name,
  label,
  describedBy,
  text,
  limit,
  placeholder,
  part,
  isTall = false,
  whenEmptied,
  onLeave,
  clean = asIs,
  save,
}: {
  /** Tells its words apart from those of the other fields. */
  name: string;
  label: string;
  describedBy?: string | undefined;
  /** The text that the server has. */
  text: string;
  limit: number;
  placeholder?: string | undefined;
  /** By what the dialog can be asked to open at it. */
  part?: ProjectSettingsPlace["part"];
  isTall?: boolean;
  /** What is said when an emptied text gave the old one back. */
  whenEmptied?: string;
  /** What Escape leads to once nothing is unsaved. The dialog closes when it is missing. */
  onLeave?: () => void;
  /** The text to save, or undefined to give the old one back. */
  clean?: (text: string) => string | undefined;
  save: (text: string, expected: string) => Promise<SaveOutcome>;
}) {
  const { at, ask } = useSettings();
  const field = useRef<HTMLTextAreaElement>(null);
  const { draft, value, count, over, ...is } = useDraft(name, label, field, {
    text,
    limit,
    clean,
    save,
  });
  const isAsked = part !== undefined && at.part === part;
  useLayoutEffect(() => {
    if (!isAsked) return;
    field.current?.scrollIntoView?.({ block: "center" });
    field.current?.focus({ preventScroll: true });
  }, [isAsked, at]);

  function press(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      void draft.save();
    } else if (event.key === "Escape" && is.isUnsaved) {
      event.preventDefault();
      event.stopPropagation();
      ask(draft, onLeave);
    }
  }
  /** Keeps the focus in the text, so that a press does not leave it first. */
  const stays = (event: MouseEvent) => event.preventDefault();
  return (
    <div className="flex min-w-0 flex-col gap-1.5" onBlur={is.onBlur}>
      <textarea
        ref={field}
        aria-label={label}
        aria-describedby={describedBy}
        aria-invalid={over > 0 || undefined}
        data-part={part}
        className={cx(
          fieldLook,
          "field-sizing-content w-full resize-y px-3 py-2 text-ui",
          isTall ? "max-h-140 min-h-60" : "max-h-90 min-h-24",
        )}
        placeholder={placeholder}
        value={value}
        readOnly={is.isOff}
        onChange={(event) => draft.write(event.target.value)}
        onKeyDown={press}
      />
      <div className="flex min-h-7 flex-wrap items-center gap-2">
        {is.isUnsaved && !is.isStale && (
          <>
            <Button
              size="small"
              variant="primary"
              disabled={over > 0 || is.isOff || is.isSaving}
              focusableWhenDisabled
              onMouseDown={stays}
              onClick={() => {
                void draft.save();
                field.current?.focus();
              }}
            >
              Save
            </Button>
            <Button
              size="small"
              variant="quiet"
              disabled={is.isSaving}
              focusableWhenDisabled
              onMouseDown={stays}
              onClick={() => {
                draft.discard();
                field.current?.focus();
              }}
            >
              Discard
            </Button>
          </>
        )}
        <span
          role={over > 0 ? "alert" : undefined}
          className={cx(
            "ms-auto text-small tabular-nums",
            over > 0 ? "font-medium text-error" : "text-muted",
          )}
        >
          {`${count} / ${limit}`}
          {over > 0 && ` · ${tooLong(over)}`}
        </span>
      </div>
      {is.gaveBack && whenEmptied && (
        <p role="status" className="text-small text-muted">
          {whenEmptied}
        </p>
      )}
      <Failure>{is.failure}</Failure>
      {is.isStale && (
        <ChangedElsewhere draft={draft} text={text} canSave={!is.isOff && over === 0} />
      )}
    </div>
  );
}
