import { Square } from "lucide-react";
import { useRef, useState } from "react";
import { commandById, runCommand } from "../commands/registry";
import { agentRunning, canSend } from "../sessions/current";
import { useSource } from "../sessions/data";
import type { Session } from "../sessions/model";
import { IconButton } from "../ui/IconButton";
import { getDraft, setDraft } from "./drafts";
import { clearFailure, showFailure, useFailure } from "./failures";
import { MessageField, SendButton } from "./MessageField";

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
  const sendable = canSend(session);
  const message = messageText(text);
  const failure = useFailure(id);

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
    void source.send(id, message, "start").then((outcome) => {
      if (outcome.ok) return;
      showFailure(id, outcome.failure.message);
      if (getDraft(id) === "") change(message);
    });
  };

  const stop = () => {
    runCommand(commandById("session.stop"));
    field.current?.focus();
  };

  return (
    <MessageField
      focusKey={id}
      fieldRef={field}
      value={text}
      onChange={type}
      onSend={send}
      placeholder="Send a message"
      failure={failure}
      action={
        agentRunning(session) ? (
          <IconButton label="Stop" icon={<Square />} onClick={stop} />
        ) : sendable && message ? (
          <SendButton onClick={send} />
        ) : null
      }
    />
  );
}
