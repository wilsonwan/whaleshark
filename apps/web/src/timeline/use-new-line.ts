import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { pageCovered } from "../layout";
import { placeVisit, type Session, useSource, wasOpenedUnread } from "../sessions";
import { keepSeenPlace, seenPlace } from "./seen-places";

/**
 * The number of the newest item that the person had seen when an unread conversation of a project
 * came before their eyes, for as long as they stay in it. Null when nothing is new, or when this
 * device does not know. Also gives what takes it back.
 */
export function useNewLine(
  { machine, id, unread, mission }: Session,
  { visible, isAtEnd, newest }: { visible: boolean; isAtEnd: boolean; newest: number },
) {
  const source = useSource();
  const conversation = mission ? (source.forMachine ? id : `${machine}/${id}`) : null;
  const [seen, setSeen] = useState<number | null>(null);
  const isUnread = useRef(unread);
  /** The visit in which something came over the page, which is no reason to forget the place. */
  const coveredIn = useRef<number | null>(null);
  useLayoutEffect(() => {
    isUnread.current = unread;
  }, [unread]);

  // A layout effect, because what marks the conversation as read is a later effect.
  useLayoutEffect(() => {
    if (conversation === null || !visible) return;
    const look = () => {
      if (isUnread.current) setSeen(seenPlace(conversation));
    };
    if (coveredIn.current === placeVisit()) look();
    else if (isUnread.current || wasOpenedUnread(id)) setSeen(seenPlace(conversation));
    else setSeen(null);
    coveredIn.current = null;
    // Before the listeners that mark it as read, which do not capture.
    window.addEventListener("focus", look, true);
    return () => {
      window.removeEventListener("focus", look, true);
      if (pageCovered()) coveredIn.current = placeVisit();
      else setSeen(null);
    };
  }, [conversation, id, visible]);

  useEffect(() => {
    if (conversation === null || !isAtEnd || unread || !newest) return;
    const note = () => {
      if (document.hasFocus()) keepSeenPlace(conversation, newest);
    };
    note();
    window.addEventListener("focus", note);
    return () => window.removeEventListener("focus", note);
  }, [conversation, isAtEnd, unread, newest]);

  return { seen, clear: useCallback(() => setSeen(null), []) };
}
