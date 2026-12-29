import {
  createContext,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
  type ComponentType,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";

type HeaderLayout = "empty-automations" | "shifted-session" | undefined;

interface HeaderPlaces {
  setLayout: (layout: HeaderLayout) => void;
  belongsTo: HTMLElement | null;
  buttons: HTMLElement | null;
  Menu: ComponentType<{ children?: ReactNode }>;
  /** Whether the menu holds what else would be a button. */
  isShort: boolean;
}

const Places = createContext<HeaderPlaces | null>(null);

/** Gives the places in the header that a page may fill, and the provider the page lies in. */
export function useHeaderPlaces(Menu: HeaderPlaces["Menu"], isShort = false) {
  const [belongsTo, setBelongsTo] = useState<HTMLElement | null>(null);
  const [buttons, setButtons] = useState<HTMLElement | null>(null);
  const [layout, setLayout] = useState<HeaderLayout>();
  const places = useMemo(
    () => ({ belongsTo, buttons, Menu, setLayout, isShort }),
    [belongsTo, buttons, Menu, isShort],
  );
  return { layout, places, setBelongsTo, setButtons, Provider: Places };
}

export function useHeaderLayout(layout: HeaderLayout) {
  const setLayout = useContext(Places)?.setLayout;
  useLayoutEffect(() => {
    setLayout?.(layout);
    return () => setLayout?.(undefined);
  }, [layout, setLayout]);
}

/** Finds the button of the menu in a header that is short. Without one, a page has its buttons. */
export function useShortHeader() {
  const places = useContext(Places);
  if (!places?.isShort) return undefined;
  return () => places.buttons?.querySelector<HTMLElement>("[aria-haspopup=menu]") ?? null;
}

/** Puts what a page belongs to, its few buttons and the items of its menu in the header above it. */
export function PageHeader({
  belongsTo,
  menu,
  children,
}: {
  belongsTo?: ReactNode;
  menu?: ReactNode;
  children?: ReactNode;
}) {
  const places = useContext(Places);
  return (
    <>
      {places?.belongsTo && createPortal(belongsTo, places.belongsTo)}
      {places?.buttons &&
        createPortal(
          <>
            {children}
            {menu && <places.Menu>{menu}</places.Menu>}
          </>,
          places.buttons,
        )}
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
