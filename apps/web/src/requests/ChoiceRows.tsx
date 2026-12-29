import { Clock } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useId, useState } from "react";
import { cx } from "../ui/classes";
import { Revealed } from "../ui/Revealed";

export interface Choice {
  label: string;
  description?: string | null;
}

const advised = /\s*\(recommended\)\s*$/i;

/** The label of a choice without the word that advises it, which shows as a badge instead. */
export const choiceWords = (label: string) => {
  const words = label.replace(advised, "");
  return words && words !== label ? { words, isAdvised: true } : { words: label, isAdvised: false };
};

const mostNumbers = 9;
const field = "input, textarea, select, [contenteditable], [role=textbox]";

/**
 * Moves the mark among the choices of a card with the keys, and never answers. `card` is what the
 * keys were pressed in.
 */
export function markChoice(event: KeyboardEvent<HTMLElement>, card: HTMLElement) {
  const { key, target } = event;
  if (
    event.defaultPrevented ||
    event.nativeEvent.isComposing ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    !(target instanceof HTMLElement) ||
    target.closest(field)
  )
    return;
  const choices = [...card.querySelectorAll<HTMLElement>("[data-choice]")];
  const at = choices.indexOf(target.closest<HTMLElement>("[data-choice]")!);
  if (key === "Enter" && at >= 0 && event.repeat) {
    event.preventDefault();
    return;
  }
  const next = /^[1-9]$/.test(key)
    ? Number(key) - 1
    : at < 0
      ? target === card && key === "ArrowDown"
        ? 0
        : -1
      : ({
          ArrowDown: Math.min(at + 1, choices.length - 1),
          ArrowUp: Math.max(at - 1, 0),
          Home: 0,
          End: choices.length - 1,
        }[key] ?? -1);
  const choice = choices[next];
  if (!choice) return;
  event.preventDefault();
  choice.focus();
}

function Badge() {
  return (
    <span className="ml-auto shrink-0 rounded-full bg-fill-strong px-2 text-meta leading-5 text-muted">
      Recommended
    </span>
  );
}

const rowLook = "flex min-h-9 w-full min-w-0 items-start gap-2.5 px-2 py-2 text-left text-ui";

function Words({ choice, number, end }: { choice: Choice; number: number; end?: ReactNode }) {
  const { words, isAdvised } = choiceWords(choice.label);
  return (
    <>
      <span aria-hidden className="w-3 shrink-0 text-center text-small leading-5 text-muted">
        {number <= mostNumbers && number}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex min-w-0 flex-wrap items-start gap-x-2">
          <span className="min-w-0 wrap-anywhere">
            <Revealed text={words} />
          </span>
          {isAdvised && <Badge />}
        </span>
        {choice.description && (
          <span className="text-small text-muted wrap-anywhere">
            <Revealed text={choice.description} />
          </span>
        )}
      </span>
      {end}
    </>
  );
}

/** The choices of a question as rows, of which one press answers. They are one stop for Tab. */
export function ChoiceRows({
  choices,
  label,
  sending,
  isOff,
  onChoose,
  after,
}: {
  choices: readonly Choice[];
  label: string;
  /** The place of the choice whose answer is on its way. */
  sending: number | null;
  isOff: boolean;
  onChoose: (choice: number) => void;
  /** One more row at the end. */
  after?: ReactNode;
}) {
  const [stop, setStop] = useState(0);
  const id = useId();
  return (
    <div role="group" aria-label={label} className="flex min-w-0 flex-col divide-y divide-line">
      {choices.map((choice, index) => {
        const { words, isAdvised } = choiceWords(choice.label);
        const isSending = sending === index;
        const says = [isAdvised && "Recommended", choice.description].filter(Boolean).join(". ");
        return (
          <div key={index} className="py-0.5">
            <button
              type="button"
              data-choice=""
              tabIndex={index === Math.min(stop, choices.length - 1) ? 0 : -1}
              aria-label={words}
              aria-describedby={says ? `${id}-${index}` : undefined}
              aria-disabled={isOff || undefined}
              aria-busy={isSending || undefined}
              onFocus={() => setStop(index)}
              onClick={() => {
                if (!isOff) onChoose(index);
              }}
              className={cx(
                rowLook,
                "rounded-row outline-offset-[-2px] transition-[background-color] focus-visible:bg-accent-soft",
                isOff ? "cursor-default" : "hover:bg-hover",
                isOff && !isSending && "text-muted opacity-60",
              )}
            >
              <Words
                choice={choice}
                number={index + 1}
                end={
                  isSending && (
                    <Clock aria-hidden data-pending className="mt-0.5 size-4 shrink-0 text-muted" />
                  )
                }
              />
            </button>
            {says && (
              <span id={`${id}-${index}`} hidden>
                {says}
              </span>
            )}
          </div>
        );
      })}
      {after && <div className="py-0.5">{after}</div>}
    </div>
  );
}

/** The last row, which opens the field for an answer in the person's own words. */
export function WriteRow({
  children,
  isOff,
  onOpen,
}: {
  children: ReactNode;
  isOff: boolean;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      aria-disabled={isOff || undefined}
      onClick={() => {
        if (!isOff) onOpen();
      }}
      className={cx(
        rowLook,
        "rounded-row pl-7.5 text-muted outline-offset-[-2px]",
        isOff ? "opacity-60" : "hover:bg-hover hover:text-primary",
      )}
    >
      {children}
    </button>
  );
}

/** The choices of an answered question, with those that were taken marked. */
export function TakenChoices({
  choices,
  taken,
  mark,
}: {
  choices: readonly Choice[];
  taken: readonly string[];
  /** Stands in a chosen row. */
  mark: ReactNode;
}) {
  return (
    <ul className="flex min-w-0 flex-col divide-y divide-line">
      {choices.map((choice, index) => {
        const isTaken = taken.includes(choice.label);
        return (
          <li key={index} className={cx(rowLook, !isTaken && "text-muted")}>
            <Words choice={choice} number={index + 1} end={isTaken && mark} />
          </li>
        );
      })}
    </ul>
  );
}
