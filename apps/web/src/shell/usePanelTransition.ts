import { useEffect, useState } from "react";

const panelMs = 190;

/**
  True for the moment a region is being shown or hidden, so only that change uses the
  panel transition. A drag, a window resize or the layout restored at start do not, and neither
  does going to another `place`.
*/
export function usePanelTransition(shown: boolean, place = "") {
  const [previous, setPrevious] = useState({ shown, place });
  const [animating, setAnimating] = useState(false);
  if (previous.shown !== shown || previous.place !== place) {
    setPrevious({ shown, place });
    setAnimating(previous.place === place);
  }
  useEffect(() => {
    if (!animating) return;
    const timer = setTimeout(() => setAnimating(false), panelMs + 60);
    return () => clearTimeout(timer);
  }, [animating, shown]);
  return animating;
}
