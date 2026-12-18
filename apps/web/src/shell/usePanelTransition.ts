import { useEffect, useState } from "react";

const panelMs = 190;

/**
  True for the moment a region is being shown or hidden, so only that change uses the
  panel transition. A drag, a window resize or the layout restored at start do not.
*/
export function usePanelTransition(shown: boolean) {
  const [previous, setPrevious] = useState(shown);
  const [animating, setAnimating] = useState(false);
  if (previous !== shown) {
    setPrevious(shown);
    setAnimating(true);
  }
  useEffect(() => {
    if (!animating) return;
    const timer = setTimeout(() => setAnimating(false), panelMs + 60);
    return () => clearTimeout(timer);
  }, [animating, shown]);
  return animating;
}
