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
import { registerComposer } from "./focus";

/** The column a composer sits in, at the width of the session view's timeline. */
export const composerColumn = "mx-auto w-full max-w-[calc(780px+32px)] shrink-0 px-[16px]";

/** The round button that sends. */
export function SendButton({ onClick, disabled }: { onClick: () => void; disabled?: boolean }) {
  return (
    <BaseButton
      aria-label="Send"
      onClick={onClick}
      disabled={disabled}
      className="flex size-7 shrink-0 items-center justify-center rounded-full bg-btn-primary text-btn-primary-fg transition-colors not-data-disabled:hover:bg-btn-primary-hover disabled:cursor-not-allowed disabled:opacity-45 data-disabled:cursor-not-allowed data-disabled:opacity-45 [&_svg]:size-4 [&_svg]:stroke-[2]"
    >
      <ArrowUp aria-hidden />
    </BaseButton>
  );
}

/**
  The field both composers write in: a text area that grows with its text up to its largest
  height, where Enter sends and Shift+Enter starts a new line, with the button at the right end
  that `action` gives and the failure of the last send on a line below, announced politely. The
  field registers under `focusKey`, so focus can be put in it.
*/
export function MessageField({
  focusKey,
  value,
  onChange,
  onSend,
  placeholder,
  action,
  failure,
  readOnly,
  fieldRef,
}: {
  focusKey: string;
  value: string;
  onChange: (next: string) => void;
  onSend: () => void;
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
    if (event.key !== "Enter" || event.shiftKey) return;
    // While an input method composes text, Enter belongs to it.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    onSend();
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
