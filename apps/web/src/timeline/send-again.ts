import { createContext, useContext } from "react";
import type { Session, SessionSource } from "../sessions";
import { startsTurn, type TimelineItem } from "./model";

export interface SendAgain {
  /** The turn end that the conversation ends with. */
  end: string;
  project: string;
  /** Sends the turn's message again. Gives why it could not, or null. */
  send: () => Promise<string | null>;
}

const SendAgainContext = createContext<SendAgain | null>(null);

export const SendAgainProvider = SendAgainContext.Provider;

export function useSendAgain() {
  return useContext(SendAgainContext);
}

/**
 * Null unless the conversation ends with a turn that failed because no one is signed in, or
 * because its project is not trusted. Null too when the agent began that turn itself.
 */
export function sendAgain(
  source: Pick<SessionSource, "send">,
  session: Pick<Session, "id" | "project" | "archivedAt">,
  items: readonly TimelineItem[],
): SendAgain | null {
  const end = items.at(-1);
  if (session.archivedAt !== null || end?.kind !== "turn-end") return null;
  if (end.outcome !== "failed" || !(end.signedOut ?? end.untrusted)) return null;
  const message = items.findLast(startsTurn);
  if (message?.kind !== "user") return null;
  return {
    end: end.id,
    project: session.project,
    async send() {
      const sent = await source.send(
        session.id,
        message.text,
        "start",
        message.attachments?.map(({ id }) => id),
        true,
      );
      return sent.ok ? null : sent.failure.message;
    },
  };
}
