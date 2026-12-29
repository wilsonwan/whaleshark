import { useEffect, useState } from "react";

const examples = [
  "Move all our services to the new log-in",
  "Plan the summer fair and keep track of who does what",
  "Every Friday, list what customers asked for",
];
const shownMs = 4000;

const isStill = () => globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

/** An example of a goal in an empty field. They take turns once, and then the first one stays. */
export function GoalExample({ hasEnded }: { hasEnded: boolean }) {
  const [turn, setTurn] = useState(0);
  const moves = !hasEnded && turn < examples.length;
  useEffect(() => {
    if (!moves || isStill()) return;
    const timer = setTimeout(() => setTurn(turn + 1), shownMs);
    return () => clearTimeout(timer);
  }, [moves, turn]);
  return (
    <p
      key={turn}
      aria-hidden
      data-example
      className="pointer-events-none absolute inset-0 overflow-hidden px-3 py-2 text-subtle opacity-100 transition-opacity duration-300 motion-reduce:transition-none starting:opacity-0"
    >
      {examples[hasEnded ? 0 : turn % examples.length]}
    </p>
  );
}
