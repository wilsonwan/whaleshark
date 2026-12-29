import { errorCode } from "@whaleshark/protocol";
import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from "react";
import { blockedBy, type BoxAnswer, machineOf } from "../composer";
import { ready, type Session, useConnection, useSource } from "../sessions";
import { useAnswerCapabilities } from "./answer-files";
import { answeredAt } from "./answered";
import type { Answering } from "./answering";
import type { Question, RequestDetails } from "./model";
import { settleTime, useShownAt } from "./settle";

/** The question on the card above a message box, which words from the box may answer. */
interface Asked {
  question: Question;
  answering: Answering;
  at: number;
}

const asked = new Map<string, Asked>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function changed() {
  for (const listener of listeners) listener();
}

const nothing = () => () => {};

/**
 * Lets the message box of the conversation at `place` answer a question that stands above it, when
 * it is the only one there and takes own words. `isAlone` is whether nothing else waits there.
 */
export function useOfferToBox(
  place: string,
  answering: Answering,
  details: RequestDetails | null,
  isAlone: boolean,
) {
  const shownAt = useShownAt(details !== null);
  const questions = details?.kind === "question" ? details.questions : [];
  const question = isAlone && questions.length === 1 && questions[0]?.written ? questions[0] : null;
  useLayoutEffect(() => {
    if (!question) return;
    const entry = { question, answering, at: shownAt.current };
    asked.set(place, entry);
    changed();
    return () => {
      if (asked.get(place) !== entry) return;
      asked.delete(place);
      changed();
    };
  }, [place, answering, question, shownAt]);
}

/** Whether the question has been on the page for so long that words in the box can be about it. */
function useSettled(entry: Asked | undefined) {
  const [settled, setSettled] = useState<Answering>();
  useEffect(() => {
    if (!entry) return;
    const left = entry.at + settleTime - performance.now();
    const timer = setTimeout(() => setSettled(entry.answering), Math.max(0, left));
    return () => clearTimeout(timer);
  }, [entry]);
  return !!entry && settled === entry.answering;
}

/** Lets the message box of a thread answer. Undefined while what is sent from it is a message. */
export function useBoxAnswer(session: Session): BoxAnswer | undefined {
  const source = useSource();
  const connection = useConnection();
  const place = JSON.stringify([source.routeKey, machineOf(connection), session.id]);
  const entry = useSyncExternalStore(subscribe, () => asked.get(place));
  const isBusy = useSyncExternalStore(
    entry?.answering.subscribe ?? nothing,
    () => entry?.answering.read().busy ?? false,
  );
  const isSettled = useSettled(entry);
  const capabilities = useAnswerCapabilities(session.agent);
  if (
    session.mission?.part === undefined ||
    session.state !== "needs-you" ||
    !entry?.answering.isAbout(session.request) ||
    !isSettled ||
    !ready(connection)
  )
    return undefined;
  const { question, answering } = entry;
  const { request } = answering;
  const waits = () =>
    asked.get(place)?.answering === answering &&
    !!source
      .getState()
      ?.sessions.some(
        (row) => row.id === session.id && !!row.request && answering.isAbout(row.request),
      );
  return {
    isBusy,
    takes: (chips) =>
      !chips.length ||
      (!!capabilities &&
        !blockedBy(
          chips.filter((chip) => chip.state === "ready"),
          capabilities,
        )),
    async send({ written, attachments }, taken) {
      if (!waits()) return "The question no longer waits for an answer.";
      if (!ready(source.getConnection())) return "The answer was not sent. Try again.";
      if (answering.read().busy) return "Another answer is on its way.";
      const ticked = question.multiple ? (answering.read().chosen[0] ?? []) : [];
      const chosen = ticked.map((option) => question.options[option]!.label);
      answering.update({ busy: true, sending: "box", failure: null });
      const outcome = await source.answer(session.id, request.id, {
        kind: "question",
        answers: [{ chosen, ...(attachments.length && { attachments }), written }],
      });
      if (outcome.ok) {
        taken();
        answeredAt.note(place);
      }
      const hasEnded = outcome.ok || outcome.failure.code === errorCode.requestClosed;
      answering.update({ busy: hasEnded, sending: null });
      return outcome.ok ? null : outcome.failure.message;
    },
  };
}
