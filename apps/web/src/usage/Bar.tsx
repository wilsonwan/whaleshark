import { useLineColours } from "./looks";

/** A bar under a figure that already says the amount. The share goes from 0 to 1. */
export function Bar({ share, agent }: { share: number; agent: string | undefined }) {
  const colourOf = useLineColours();
  return (
    <span aria-hidden className="mt-1.5 block h-1.25 overflow-hidden rounded-full bg-bar-track">
      <span
        className="block h-full rounded-full bg-muted transition-[width] duration-400"
        style={{ width: share * 100 + "%", background: agent && colourOf(agent) }}
      />
    </span>
  );
}
