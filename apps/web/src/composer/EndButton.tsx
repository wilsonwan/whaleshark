import { Button as BaseButton } from "@base-ui/react/button";
import { ArrowUp, AudioLines, LoaderCircle, Play, Square } from "lucide-react";
import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { cx } from "../ui/classes";
import { KeyHint } from "../ui/KeyHint";
import { Tooltip } from "../ui/Tooltip";

export type SendLabel = "Answer" | "Resume" | "Send" | "Send now" | "Send when done";

export type EndAction =
  | { kind: "voice" }
  | { kind: "resume"; pending: boolean }
  | { kind: "stop"; label: string }
  | {
      kind: "send";
      label?: SendLabel;
      alternate?: SendLabel;
      /** Why it cannot send now. */
      reason?: string;
      disabled?: boolean;
      /** What it waits for between the press and the message going out. */
      working?: string;
      /** What it does besides sending what the box shows. */
      hint?: string;
    };

/** What Send does besides while the microphone is on, for words or for a recording. */
export const sendHints = {
  words: "Goes out as soon as the words are written",
  recording: "Ends the recording and sends it",
};

/** What Send waits for once it was pressed: for the microphone, or for an answer to be taken. */
export const sendWaits = {
  words: "Finishing dictation…",
  recording: "Sending the recording…",
  answer: "Sending the answer…",
};

const voiceLabel = "Voice conversation";

function Icon({ shown, children }: { shown: boolean; children: ReactNode }) {
  return (
    <span
      aria-hidden
      className={cx(
        "col-start-1 row-start-1 flex transition-[opacity,scale]",
        shown ? "opacity-100" : "opacity-0 motion-safe:scale-75",
      )}
    >
      {children}
    </span>
  );
}

function hintOf(action: EndAction, sendKey: string): ReactNode {
  if (action.kind === "voice") return voiceLabel;
  if (action.kind === "resume") return "Resume";
  if (action.kind === "stop") return action.label;
  const { label = "Send", reason, hint } = action;
  if (reason) return reason;
  return (
    <span className="flex flex-col gap-1">
      <span className="flex items-center justify-between gap-2">
        {label}
        <KeyHint>{sendKey}</KeyHint>
      </span>
      {action.alternate && (
        <span className="flex items-center justify-between gap-2">
          {action.alternate}
          <KeyHint>Alt+Enter</KeyHint>
        </span>
      )}
      {hint && <span className="text-muted">{hint}</span>}
    </span>
  );
}

function look(action: EndAction) {
  if (action.kind === "stop")
    return "bg-primary text-(--bg-sheet) not-data-disabled:hover:opacity-85";
  if (action.kind === "send" && !action.working && (action.disabled || action.reason))
    return "bg-control text-subtle";
  return "bg-accent text-accent-fg not-data-disabled:hover:bg-accent-hover";
}

/**
  The button at the right end of a message box. A press counts for what the button showed when it
  began, and so does the second half of a double click, whatever the button turned into since.
*/
export function EndButton({
  action: latest,
  sendKey = "Enter",
  onPress,
  onAnswer,
  onResume,
}: {
  action: EndAction;
  sendKey?: string;
  onPress: (kind: EndAction["kind"]) => void;
  /** Takes a press on "Answer", in place of `onPress`. */
  onAnswer?: () => void;
  onResume?: () => void;
}) {
  const [held, setHeld] = useState<EndAction>();
  const pressed = useRef<EndAction>(undefined);
  const clicked = useRef<EndAction>(undefined);
  const action = held ?? latest;
  useEffect(() => {
    if (!held) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const release = () => {
      timer = setTimeout(() => setHeld(undefined));
    };
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", release);
    };
  }, [held]);
  const click = ({ detail }: MouseEvent) => {
    const shown = detail > 1 ? clicked.current : detail === 1 ? pressed.current : undefined;
    const meant = shown ?? action;
    clicked.current = meant;
    setHeld(undefined);
    if (meant.kind === "send" && meant.label === "Resume") onResume?.();
    else if (onAnswer && meant.kind === "send" && meant.label === "Answer") onAnswer();
    else onPress(meant.kind);
  };
  const send = action.kind === "send" ? action : undefined;
  const resuming = action.kind === "resume" && action.pending;
  const working = !!send?.working || resuming;
  const label =
    action.kind === "voice"
      ? voiceLabel
      : action.kind === "resume"
        ? "Resume"
        : (send?.working ?? action.label ?? ("Send" as const));
  const showLabel = action.kind === "send" && label === "Resume";
  return (
    <Tooltip content={hintOf(action, sendKey)}>
      <BaseButton
        data-end-button={action.kind}
        aria-label={label}
        aria-busy={working}
        aria-description={send?.reason ?? send?.hint}
        disabled={!!(send?.disabled || send?.reason || working)}
        focusableWhenDisabled={!!send?.reason}
        onPointerDown={({ button }) => {
          if (button !== 0) return;
          pressed.current = action;
          setHeld(action);
        }}
        onClick={click}
        className={cx(
          "grid size-8 shrink-0 place-items-center rounded-full transition-[color,background-color,opacity] data-disabled:cursor-default [&_svg]:size-4 [&_svg]:stroke-[2]",
          look(action),
          showLabel && "w-auto px-3 text-small font-medium",
        )}
      >
        {showLabel && <span className="col-start-1 row-start-1">{label}</span>}
        <Icon shown={!!send && !send.working && !showLabel}>
          <ArrowUp />
        </Icon>
        <Icon shown={action.kind === "voice"}>
          <AudioLines />
        </Icon>
        <Icon shown={action.kind === "stop"}>
          <Square className="size-3! fill-current" />
        </Icon>
        <Icon shown={action.kind === "resume" && !resuming}>
          <Play className="fill-current" />
        </Icon>
        <Icon shown={working}>
          <LoaderCircle className={cx(working && "motion-safe:animate-spin")} />
        </Icon>
      </BaseButton>
    </Tooltip>
  );
}
