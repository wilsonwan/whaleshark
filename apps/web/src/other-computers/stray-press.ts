import { useEffect, useState } from "react";

const strayPressMs = 1000;

/** False for the first second, in which a press was meant for what the window showed before. */
export function usePastStrayPress(): boolean {
  const [isPast, setPast] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setPast(true), strayPressMs);
    return () => clearTimeout(timer);
  }, []);
  return isPast;
}
