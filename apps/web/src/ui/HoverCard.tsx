import { PreviewCard } from "@base-ui/react/preview-card";
import type { ReactNode } from "react";
import type { ShownCard } from "./hover-card";

/** One line of a hover card: what it is about as an icon, then the text. */
export function HoverFact({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <span className="flex min-w-0 items-start gap-2">
      <span className="grid h-[1.4em] w-4 shrink-0 place-items-center text-muted [&_svg]:size-3.5">
        {icon}
      </span>
      <span className="min-w-0 flex-1 wrap-anywhere">{children}</span>
    </span>
  );
}

const places = {
  beside: { side: "right", sideOffset: 12 },
  below: { side: "bottom", sideOffset: 4 },
} as const;

/**
  What `useHoverCard` shows, beside its row or just below it. It is hidden from screen readers, so the row's
  description has to say the same.
*/
export function HoverCard({
  shown,
  onStay,
  onLeave,
  place = "beside",
  children,
}: {
  shown: ShownCard;
  onStay: () => void;
  onLeave: () => void;
  place?: keyof typeof places;
  children: ReactNode;
}) {
  return (
    <PreviewCard.Root open>
      <PreviewCard.Portal>
        <PreviewCard.Positioner
          anchor={shown.anchor}
          {...places[place]}
          align="start"
          collisionPadding={8}
          className="z-50"
        >
          <PreviewCard.Popup
            aria-hidden
            data-hover-card={shown.id}
            onPointerEnter={onStay}
            onPointerLeave={onLeave}
            className="floating-layer flex w-75 max-w-[calc(100vw-1rem)] flex-col gap-1.5 rounded-card p-3.5 text-small"
          >
            {children}
          </PreviewCard.Popup>
        </PreviewCard.Positioner>
      </PreviewCard.Portal>
    </PreviewCard.Root>
  );
}
