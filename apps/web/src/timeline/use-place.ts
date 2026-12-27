import { quotePlacesFeature, type QuoteLink } from "@whaleshark/protocol";
import { useCallback, useState, useEffect, useLayoutEffect } from "react";
import {
  connectionId,
  hasFeature,
  useConnection,
  showAnswer,
  useShownPlace,
  arrivedAt,
} from "../sessions";
import type { FeedView } from "./feed";

const targetShownMs = 2000;
export function useTarget() {
  const [target, setTarget] = useState<number | null>(null);
  useEffect(() => {
    if (target === null) return;
    const timer = setTimeout(() => setTarget(null), targetShownMs);
    return () => clearTimeout(timer);
  }, [target]);
  return [target, setTarget] as const;
}

export function useQuoteAction(session: string, view: FeedView) {
  const connection = useConnection();
  const { hasOlder, from, versions } = view.timeline;
  const canQuote = hasFeature(connection, quotePlacesFeature);
  const quoteAction = useCallback(
    (link: QuoteLink) => {
      if (!canQuote) return null;
      const answer = versions.get(link.item);
      if (!(hasOlder && link.seq < from) && !(answer?.kind === "agent" && answer.seq === link.seq))
        return null;
      return () => {
        showAnswer(session, link.seq, link.item);
      };
    },
    [canQuote, versions, hasOlder, from, session],
  );
  return { quoteAction };
}

export function useArrival(
  session: string,
  view: FeedView,
  loadTo: (seq: number) => boolean,
  isPlaceFolded: boolean,
  go: (seq: number, answer: boolean) => void,
) {
  const place = useShownPlace(session);
  const connected = connectionId(useConnection());
  const { loaded, versions, from, hasOlder, gap } = view.timeline;
  const [attempt, setAttempt] = useState<{
    place: typeof place;
    connected: number;
    reloads: number;
  }>();
  const ready = place && loaded && !view.loadingOlder && !isPlaceFolded;
  const earlier = place && ((hasOlder && from > place.seq) || (gap && place.seq >= gap.before));
  const failed =
    ready &&
    earlier &&
    attempt?.place === place &&
    attempt.connected === connected &&
    attempt.reloads === view.reloads;
  useLayoutEffect(() => {
    if (!ready) return;
    if (earlier) {
      if (connected !== null && !failed && loadTo(place.seq)) {
        setAttempt({ place, connected, reloads: view.reloads });
      }
      return;
    }
    arrivedAt(place);
    if (place.answer) {
      const answer = versions.get(place.answer);
      if (answer?.kind !== "agent" || answer.seq !== place.seq) return;
    }
    go(place.seq, !!place.answer);
  }, [ready, earlier, connected, failed, place, view.reloads, loadTo, versions, go]);
  return failed ? () => setAttempt(undefined) : null;
}
