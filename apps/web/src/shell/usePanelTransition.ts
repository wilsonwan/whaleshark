import { useEffect, useState } from "react";
import { readSavedSetting } from "../saved-settings";

/**
  True for the moment a region is being shown or hidden, so only that change uses the
  panel transition. A drag, a window resize or the layout restored at start do not, and neither
  does going to another `place`.
*/
export function usePanelTransition(shown: boolean, place = "") {
  const [previous, setPrevious] = useState({ shown, place });
  const [movementMs, setMovementMs] = useState(0);
  if (previous.shown !== shown || previous.place !== place) {
    setPrevious({ shown, place });
    setMovementMs(previous.place === place ? readSavedSetting("panels.duration") : 0);
  }
  useEffect(() => {
    if (movementMs === 0) return;
    const timer = setTimeout(() => setMovementMs(0), movementMs + 60);
    return () => clearTimeout(timer);
  }, [movementMs, shown]);
  return movementMs > 0;
}
