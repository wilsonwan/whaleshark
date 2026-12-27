import { Check, Circle, CircleAlert, CirclePlay, Square } from "lucide-react";
import { cx } from "../ui/classes";
import { moving, requestLabels, type Session } from "./model";
import { displayTitle } from "./title";

const stateLabels = {
  working: "Working",
  error: "Error",
  done: "Done",
  stopped: "Stopped",
  idle: "Idle",
} as const;

/** The isolate keeps a bidirectional control in a title from reordering the rest of its line. */
export function TitleText({ title }: { title: string }) {
  return <bdi>{displayTitle(title)}</bdi>;
}

/** The state as words, with the request kind for a session that needs the user. */
export function stateText(session: Session): string {
  if (moving(session))
    return session.move?.step === "unknown"
      ? "Checking the move"
      : "Moving to " + session.move?.name;
  return session.state === "needs-you"
    ? `Needs you: ${requestLabels[session.request.kind]}`
    : stateLabels[session.state];
}

function DecisionIcon(props: React.ComponentProps<"svg">) {
  return (
    <svg
      {...props}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinejoin="round"
      strokeLinecap="round"
    >
      <path d="M12 2 22 12 12 22 2 12zM12 8v5m0 3v.2" />
    </svg>
  );
}

export const states = {
  working: [CirclePlay, "Running", "text-working"],
  "needs-you": [DecisionIcon, "Needs you", "text-appr-badge-fg"],
  done: [Check, "Done", "text-done"],
  stopped: [Square, "Stopped", "text-muted"],
  idle: [Circle, "Idle", "text-muted"],
  error: [CircleAlert, "Error", "text-error"],
} as const;

const dots = {
  asks: "bg-highlight-icon",
  working: "bg-working opacity-40 motion-safe:animate-breathe",
  unread: "bg-working",
};

export function Dot({ look, title }: { look: keyof typeof dots; title?: string }) {
  return (
    <span
      title={title}
      data-mark={look}
      className={cx("mx-0.75 size-2 shrink-0 rounded-full", dots[look])}
    />
  );
}

export interface Sentence {
  text: string;
  tone: "asks" | "failed" | "quiet";
}

/** What a session says for itself in one line. */
export function sentenceOf(session: Session): Sentence {
  if (moving(session)) return { text: stateText(session), tone: "quiet" };
  if (session.move?.step === "failed") return { text: session.move.message, tone: "failed" };
  const { line } = session;
  if (session.state === "needs-you")
    return { text: line?.kind === "request" ? line.text : stateText(session), tone: "asks" };
  const said = line && line.kind !== "request" ? line.text : "";
  if (session.state === "error") return { text: said || stateText(session), tone: "failed" };
  return { text: said || session.hold?.reason || stateText(session), tone: "quiet" };
}

export function rowSentence(session: Session): Sentence {
  return (session.parent || session.startedOn) && session.request?.kind === "secret"
    ? { text: stateText(session), tone: "asks" }
    : sentenceOf(session);
}
