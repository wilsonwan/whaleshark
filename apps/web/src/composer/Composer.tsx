import { Button as BaseButton } from "@base-ui/react/button";
import { ArrowUp, Square } from "lucide-react";
import { useCallback, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { commandById, runCommand } from "../commands/registry";
import { agentRunning, canSend } from "../sessions/current";
import { useSource } from "../sessions/data";
import type { Session } from "../sessions/model";
import { IconButton } from "../ui/IconButton";
import { getDraft, setDraft } from "./drafts";
import { clearFailure, showFailure, useFailure } from "./failures";
import { registerComposer } from "./focus";

/** The text as sent: spaces and line breaks trimmed from both ends. */
export const messageText = (text: string) => text.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, "");

/**
  Where the user writes to the agent, at the bottom of the session view. Enter sends and
  Shift+Enter starts a new line. While the agent runs, the button at the right end stops it.
  What the user typed and has not sent is kept per session for the life of the page.
*/
export function Composer({ session, onSent }: { session: Session; onSent: () => void }) {
  const source = useSource();
  const [text, setText] = useState(() => getDraft(session.id));
  const field = useRef<HTMLTextAreaElement | null>(null);
  const id = session.id;
  const fieldRef = useCallback(
    (element: HTMLTextAreaElement | null) => {
      field.current = element;
      registerComposer(id, element);
    },
    [id],
  );
  const sendable = canSend(session);
  const message = messageText(text);
  const failure = useFailure(id);

  // The field grows with its text, up to its largest height, and then scrolls.
  useLayoutEffect(() => {
    const element = field.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${element.scrollHeight}px`;
  }, [text]);

  const change = (next: string) => {
    setText(next);
    setDraft(id, next);
  };

  const type = (next: string) => {
    change(next);
    clearFailure(id);
  };

  const send = () => {
    if (!sendable || !message) return;
    change("");
    clearFailure(id);
    field.current?.focus();
    onSent();
    void source.send(id, message).then((outcome) => {
      if (outcome.ok) return;
      showFailure(id, outcome.failure.message);
      if (getDraft(id) === "") change(message);
    });
  };

  const stop = () => {
    runCommand(commandById("session.stop"));
    field.current?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== "Enter" || event.shiftKey) return;
    // While an input method composes text, Enter belongs to it.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    send();
  };

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex min-h-10 items-end gap-2 rounded-lg border border-line-strong bg-elevated py-1.5 pr-1.5 pl-3 focus-within:border-accent-border">
        <textarea
          ref={fieldRef}
          aria-label="Message"
          placeholder="Send a message"
          rows={1}
          value={text}
          onChange={(event) => type(event.target.value)}
          onKeyDown={onKeyDown}
          className="max-h-[calc(12*var(--text-prose)*var(--text-prose--line-height)+var(--spacing)*2)] min-w-0 flex-1 resize-none overflow-y-auto bg-transparent py-1 text-prose text-primary outline-none placeholder:text-subtle"
        />
        {agentRunning(session) ? (
          <IconButton label="Stop" icon={<Square />} onClick={stop} />
        ) : sendable && message ? (
          <BaseButton
            aria-label="Send"
            onClick={send}
            className="flex size-7 shrink-0 items-center justify-center rounded-full bg-btn-primary text-btn-primary-fg transition-colors hover:bg-btn-primary-hover [&_svg]:size-4 [&_svg]:stroke-[2]"
          >
            <ArrowUp aria-hidden />
          </BaseButton>
        ) : null}
      </div>
      <div aria-live="polite">
        {failure ? <p className="px-3 text-small text-error">{failure}</p> : null}
      </div>
    </div>
  );
}
