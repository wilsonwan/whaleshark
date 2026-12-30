import { createContext, useContext } from "react";
import type { Session, SessionSource } from "../sessions";
import { startsTurn, type TimelineItem } from "./model";

export const goOnText = "Continue where you stopped.";

export interface SendAgain {
  /** The turn end that the conversation ends with. */
  end: string;
  project: string;
  /** Carries on with the turn that failed. Gives why it could not, or null. */
  send: (key?: string) => Promise<string | null>;
  repeatsMessage?: boolean;
  checkedFolder?: boolean;
  blocked?: boolean;
  /** The session continues by itself when its usage limit resets. */
  scheduled?: boolean;
  /** Schedules that, or takes it back. Absent when the server cannot. */
  goOn?: (on: boolean) => Promise<string | null>;
}

const SendAgainContext = createContext<SendAgain | null>(null);

export const SendAgainProvider = SendAgainContext.Provider;

export function useSendAgain() {
  return useContext(SendAgainContext);
}

const work = new Set<TimelineItem["kind"]>(["agent", "thinking", "tool", "subagent"]);

function latestEnd(items: readonly TimelineItem[]) {
  const end = items.findLast(
    (item) =>
      item.kind !== "request" &&
      item.kind !== "threads" &&
      (item.kind !== "notice" || startsTurn(item)),
  );
  if (end?.kind !== "turn-end") return;
  if (items.some((item) => item.kind === "request" && item.outcome === "open")) return;
  return end;
}

export function resumableEnd(items: readonly TimelineItem[]) {
  const end = latestEnd(items);
  if (end?.outcome === "interrupted" || (end?.outcome === "stopped" && end.stoppedBy !== "pause"))
    return end.id;
}

/**
 * Null unless the conversation ends with a failed turn. A turn in which the agent did something, or
 * that it began itself, is told to continue; any other gets its message again. Null too when the
 * agent began itself a turn that failed for want of a sign-in or of the project's trust.
 */
export function sendAgain(
  source: Pick<SessionSource, "send" | "goOn">,
  session: Pick<Session, "id" | "project" | "archivedAt" | "limitWait" | "parent" | "state">,
  items: readonly TimelineItem[],
  canGoOn: boolean,
): SendAgain | null {
  if (session.archivedAt !== null || session.state === "needs-you") return null;
  const end = latestEnd(items);
  if (end?.outcome !== "failed") return null;
  const start = items.findLastIndex(startsTurn);
  const first = items[start];
  const message = first?.kind === "user" ? first : undefined;
  const refused = end.signedOut !== undefined || end.untrusted === true;
  const worked = (first && !message) || items.slice(start + 1).some(({ kind }) => work.has(kind));
  if (!message && (refused || !worked)) return null;
  const repeated = refused || !worked ? message : undefined;
  return {
    end: end.id,
    project: session.project,
    repeatsMessage: !!repeated,
    scheduled: session.limitWait?.action === "continue",
    ...(canGoOn &&
      session.parent == null && {
        async goOn(on: boolean) {
          const done = await source.goOn(session.id, on);
          return done.ok ? null : done.failure.message;
        },
      }),
    async send(key) {
      const args: Parameters<SessionSource["send"]> = repeated
        ? [session.id, repeated.text, "start", repeated.attachments?.map(({ id }) => id), true]
        : [session.id, goOnText, "start"];
      if (key) args[5] = key;
      if (repeated?.quotes?.length) args[7] = repeated.quotes;
      const done = await source.send(...args);
      return done.ok ? null : done.failure.message;
    },
  };
}
