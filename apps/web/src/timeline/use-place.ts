import { quotePlacesFeature, type QuoteLink } from "@whaleshark/protocol";
import { useCallback, useState, useEffect, useRef, useLayoutEffect } from "react";
import { hasFeature, useConnection, showAnswer, useShownPlace, arrivedAt } from "../sessions";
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
  const [revealed, setRevealed] = useState<string>();
  const { hasOlder, from, versions } = view.timeline;
  const canQuote = hasFeature(connection, quotePlacesFeature);
  const quoteAction = useCallback(
    (link: QuoteLink) => {
      if (!canQuote) return null;
      const answer = versions.get(link.item);
      if (!(hasOlder && link.seq < from) && !(answer?.kind === "agent" && answer.seq === link.seq))
        return null;
      return () => {
        setRevealed(link.item);
        showAnswer(session, link.seq, link.item);
      };
    },
    [canQuote, versions, hasOlder, from, session],
  );
  return { revealed, quoteAction };
}

export function useArrival(
  session: string,
  view: FeedView,
  loadTo: (seq: number) => void,
  isPlaceFolded: boolean,
  go: (seq: number, answer: boolean) => void,
) {
  const place = useShownPlace(session);
  const { loaded, versions } = view.timeline;
  const askedFrom = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (!place || !loaded || view.loadingOlder) return;
    if (isPlaceFolded) return;
    const { from, hasOlder } = view.timeline;
    if (hasOlder && from > place.seq && askedFrom.current !== from) {
      askedFrom.current = from;
      loadTo(place.seq);
      return;
    }
    askedFrom.current = null;
    arrivedAt(place);
    if (place.answer) {
      const answer = versions.get(place.answer);
      if (answer?.kind !== "agent" || answer.seq !== place.seq) return;
    }
    go(place.seq, !!place.answer);
  });
}
