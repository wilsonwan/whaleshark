import { ArrowUp, Check } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { useFollowUpDelivery } from "../../delivery";
import { useCapabilities } from "../../new-session";
import { agentRunning, ReviewReply, useConnection, useSource, type Session } from "../../sessions";
import { cx, fieldLook } from "../../ui/classes";
import { IconButton } from "../../ui/IconButton";
import { Failure } from "../rows";
import { useSettings } from "./context";
import { Block } from "./Row";

const firstLine = "About the memory of this project:";
/** How long the tick for a sent message stays, in milliseconds. */
const sentMs = 5000;

/** What was begun for each project, with the key of a message that may have arrived already. */
const begun = new Map<string, { text: string; reply: ReviewReply }>();

/** Asks the coordinator to change its memory, as a message in its chat. */
export function AskForChange() {
  const { project, locked } = useSettings();
  const { coordinator, data } = project;
  const session = coordinator?.archivedAt === null ? coordinator : undefined;
  const reason =
    locked === "archived"
      ? "The project is archived."
      : locked === "away"
        ? "Its computer is not connected."
        : data.pausedAt
          ? "The project is paused."
          : session
            ? undefined
            : "The coordinator has no session now.";
  return (
    <Block
      title="Ask for a change"
      note={reason ?? "This goes to the coordinator as a message in its chat."}
    >
      <Box key={project.key} name={project.key} session={reason ? undefined : session} />
    </Block>
  );
}

function Box({ name, session }: { name: string; session: Session | undefined }) {
  const source = useSource();
  const { steer } = useCapabilities(source, session?.agent ?? "");
  const followUp = useFollowUpDelivery(useConnection(), steer);
  const [text, setText] = useState(begun.get(name)?.text ?? "");
  const [state, setState] = useState({ isBusy: false, failure: "", sent: 0 });
  const field = useRef<HTMLTextAreaElement>(null);
  const hint = useId();
  const { isBusy, failure, sent } = state;
  useEffect(() => {
    if (!sent) return;
    const timer = setTimeout(() => setState((now) => ({ ...now, sent: 0 })), sentMs);
    return () => clearTimeout(timer);
  }, [sent]);

  const kept = () => {
    const before = begun.get(name) ?? { text: "", reply: new ReviewReply(() => {}) };
    begun.set(name, before);
    return before;
  };
  const write = (next: string) => {
    kept().text = next;
    setText(next);
  };
  async function send() {
    const words = text.trim();
    if (!words || !session || isBusy) return;
    setState({ isBusy: true, failure: "", sent: 0 });
    const outcome = await kept().reply.send(
      source,
      session.id,
      `${firstLine}\n${words}`,
      agentRunning(session) ? followUp : "start",
    );
    if (outcome.ok) {
      begun.delete(name);
      setText("");
    }
    setState({
      isBusy: false,
      failure: outcome.ok ? "" : outcome.failure.message,
      sent: outcome.ok ? Date.now() : 0,
    });
    field.current?.focus();
  }
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex min-w-0 items-end gap-2">
        <textarea
          ref={field}
          aria-label="What should the coordinator remember or forget?"
          aria-describedby={hint}
          placeholder="What should the coordinator remember or forget?"
          className={cx(
            fieldLook,
            "field-sizing-content max-h-40 min-h-8.5 min-w-0 flex-1 resize-none px-3 py-1.5 text-ui disabled:opacity-45",
          )}
          rows={1}
          value={text}
          readOnly={isBusy}
          disabled={!session}
          onChange={(event) => write(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            void send();
          }}
        />
        <IconButton
          label="Send"
          icon={<ArrowUp />}
          disabled={!session || !text.trim() || isBusy}
          focusableWhenDisabled
          onClick={() => void send()}
        />
      </div>
      <p id={hint} role="status" className="flex min-h-5 items-center gap-1 text-small text-muted">
        {sent > 0 && (
          <>
            <Check aria-hidden className="size-3.5" />
            Sent
          </>
        )}
      </p>
      <Failure>{failure}</Failure>
    </div>
  );
}
