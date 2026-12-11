import { Button as BaseButton } from "@base-ui/react/button";
import { ArrowUp } from "lucide-react";
import {
  useCallback,
  useLayoutEffect,
  useRef,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { KeyHint } from "../ui/KeyHint";
import { Tooltip } from "../ui/Tooltip";
import { registerComposer } from "./focus";

export const composerColumn = "mx-auto w-full max-w-[calc(780px+32px)] shrink-0 px-[16px]";

/** What Enter does while a turn runs: "Steer" or "Queue". The button says it, with its shortcut. */
export type SendLabel = "Send" | "Steer" | "Queue";

export function SendButton({
  onClick,
  disabled,
  label = "Send",
}: {
  onClick: () => void;
  disabled?: boolean;
  label?: SendLabel;
}) {
  return (
    <Tooltip
      content={
        <span className="flex items-center gap-2">
          {label}
          <KeyHint>Enter</KeyHint>
        </span>
      }
    >
      <BaseButton
        aria-label={label}
        onClick={onClick}
        disabled={disabled}
        className="flex size-7 shrink-0 items-center justify-center rounded-full bg-btn-primary text-btn-primary-fg transition-colors not-data-disabled:hover:bg-btn-primary-hover disabled:cursor-not-allowed disabled:opacity-45 data-disabled:cursor-not-allowed data-disabled:opacity-45 [&_svg]:size-4 [&_svg]:stroke-[2]"
      >
        <ArrowUp aria-hidden />
      </BaseButton>
    </Tooltip>
  );
}

export function MessageField({
  focusKey,
  value,
  onChange,
  onSend,
  onAltArrowUp,
  placeholder,
  action,
  failure,
  readOnly,
  fieldRef,
}: {
  focusKey: string;
  value: string;
  onChange: (next: string) => void;
  /** Called for Enter, or for Alt+Enter with `queue`. Not called for a key held down. */
  onSend: (queue: boolean) => void;
  /** Called for Alt+Up. Returns whether it used the key. */
  onAltArrowUp?: () => boolean;
  placeholder: string;
  action: ReactNode;
  failure: string | null;
  readOnly?: boolean;
  fieldRef?: RefObject<HTMLTextAreaElement | null>;
}) {
  const own = useRef<HTMLTextAreaElement | null>(null);
  const field = fieldRef ?? own;
  const ref = useCallback(
    (element: HTMLTextAreaElement | null) => {
      field.current = element;
      registerComposer(focusKey, element);
    },
    [field, focusKey],
  );

  useLayoutEffect(() => {
    const element = field.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${element.scrollHeight}px`;
  }, [field, value]);

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // While an input method composes text, its keys belong to it.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (
      event.key === "ArrowUp" &&
      event.altKey &&
      !event.shiftKey &&
      !event.ctrlKey &&
      !event.metaKey
    ) {
      if (!event.repeat && onAltArrowUp?.()) event.preventDefault();
      return;
    }
    if (event.key !== "Enter" || event.shiftKey) return;
    event.preventDefault();
    if (!event.repeat) onSend(event.altKey);
  };

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex min-h-10 items-end gap-2 rounded-lg border border-line-strong bg-elevated py-1.5 pr-1.5 pl-3 focus-within:border-accent-border">
        <textarea
          ref={ref}
          aria-label="Message"
          placeholder={placeholder}
          rows={1}
          value={value}
          readOnly={readOnly}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={onKeyDown}
          className="max-h-[calc(12*var(--text-prose)*var(--text-prose--line-height)+var(--spacing)*2)] min-w-0 flex-1 resize-none overflow-y-auto bg-transparent py-1 text-prose text-primary outline-none placeholder:text-subtle"
        />
        {action}
      </div>
      <div aria-live="polite">
        {failure ? <p className="px-3 text-small text-error">{failure}</p> : null}
      </div>
    </div>
  );
}
