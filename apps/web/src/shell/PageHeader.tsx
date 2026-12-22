import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

interface HeaderPlaces {
  belongsTo: HTMLElement | null;
  buttons: HTMLElement | null;
}

const Places = createContext<HeaderPlaces | null>(null);

/** Gives the places in the header that a page may fill, and the provider the page lies in. */
export function useHeaderPlaces() {
  const [belongsTo, setBelongsTo] = useState<HTMLElement | null>(null);
  const [buttons, setButtons] = useState<HTMLElement | null>(null);
  const places = useMemo(() => ({ belongsTo, buttons }), [belongsTo, buttons]);
  return { places, setBelongsTo, setButtons, Provider: Places };
}

/** Puts what a page belongs to, and its few buttons, in the header above it. */
export function PageHeader({
  belongsTo,
  children,
}: {
  belongsTo?: ReactNode;
  children?: ReactNode;
}) {
  const places = useContext(Places);
  return (
    <>
      {places?.belongsTo && createPortal(belongsTo, places.belongsTo)}
      {places?.buttons && createPortal(children, places.buttons)}
    </>
  );
}

export function PageTitle({ title, belongsTo }: { title: ReactNode; belongsTo?: ReactNode }) {
  return (
    <div className="flex min-w-0 items-baseline gap-2.5 px-1.5">
      <span data-page-title="" className="min-w-0 truncate text-title">
        {title}
      </span>
      {belongsTo && (
        <span className="min-w-12 shrink-4 truncate text-muted @max-md:hidden">{belongsTo}</span>
      )}
    </div>
  );
}
