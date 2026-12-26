import {
  createContext,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { cx } from "./classes";
import { ResizeHandle } from "./ResizeHandle";
import { clamp, columnWidth, manualWidth } from "./size";

/** The least width that shows both columns, in pixels. Below it the detail takes the list's place. */
export const bothColumnsFrom = 900;
/** The least width dragging leaves the detail, in pixels. */
const detailMinWidth = 480;

const ListBeside = createContext(false);
/** Whether the list stands beside the detail. When it does not, the detail offers a way back. */
export const useListBeside = () => useContext(ListBeside);

const typing = "input, textarea, select, [contenteditable='true']";
const covering = "[role='dialog'], [role='menu'], [role='listbox']";

const column = (page: ParentNode, name: "list" | "detail") =>
  page.querySelector<HTMLElement>(`[data-column="${name}"]`);

/**
  What takes the focus on a page with a `ListDetail`: the `[data-focus]` of the detail, else the row
  last used, `[data-row][data-current]`, else the `[data-focus]` of the list.
*/
export function columnFocus(page: ParentNode) {
  const list = column(page, "list");
  return (
    column(page, "detail")?.querySelector<HTMLElement>("[data-focus]") ??
    list?.querySelector<HTMLElement>("[data-row][data-current]") ??
    list?.querySelector<HTMLElement>("[data-focus]")
  );
}

/** For a list's `onKeyDown`: Up, Down, Home and End move between its `[data-row]` elements. */
export function moveAmongRows(event: KeyboardEvent<HTMLElement>) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const target = event.target as HTMLElement;
  const row = target.closest<HTMLElement>("[data-row]");
  if (!row && target !== event.currentTarget) return;
  const rows = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-row]")];
  const at = row ? rows.indexOf(row) : -1;
  const next = {
    ArrowDown: rows[at + 1],
    ArrowUp: rows[at - 1],
    Home: rows[0],
    End: rows.at(-1),
  }[event.key];
  if (!next) return;
  event.preventDefault();
  next.focus();
}

export interface ListDetailProps {
  /** Names the list where its width is changed, such as "list". */
  name: string;
  list: ReactNode;
  /** What was chosen. Without it, a wide page shows `empty` and a small one only the list. */
  detail?: ReactNode;
  /**
    What stands beside the list while nothing is chosen, where there is room for both. It is built
    only then, takes no focus, and Escape leaves it as it is.
  */
  preview?: () => ReactNode;
  empty: ReactNode;
  /** The width of the list, in pixels. `onWidthChange` stores it when `done`. */
  width: number;
  widths: { default: number; min: number };
  onWidthChange: (width: number, done: boolean) => void;
  /** Changes whenever the person goes somewhere. The focus then moves to what is shown. */
  place: unknown;
  /** Asked before the focus moves. */
  takesFocus?: () => boolean;
  /** Escape, pressed outside a field and with nothing open above the page. */
  onClose: () => void;
  canClose?: (detail: HTMLElement) => boolean;
}

/**
  A list with the chosen item beside it. A list that has been shown stays mounted when the item
  takes its place, so it is as it was on the way back.
*/
export function ListDetail({
  name,
  list,
  detail,
  preview,
  empty,
  width,
  widths,
  onWidthChange,
  place,
  takesFocus,
  onClose,
  canClose,
}: ListDetailProps) {
  const root = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ room: number; windowWidth: number }>();
  const room = size?.room;
  const listUsed = useRef(false);
  const open = detail !== undefined;
  const wide = room !== undefined && (room === 0 || room >= bothColumnsFrom);
  const listShown = room !== undefined && (wide || !open);
  if (listShown) listUsed.current = true;
  const roomy = room !== undefined && room >= bothColumnsFrom;
  const previewed = roomy && !open ? preview?.() : undefined;

  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    const measure = () => setSize({ room: element.clientWidth, windowWidth: window.innerWidth });
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const measured = room !== undefined;
  const takeFocus = useEffectEvent(() => {
    const page = root.current;
    if (!page) return;
    const shown = column(page, "detail");
    if (shown) shown.scrollTop = 0;
    if (takesFocus?.() ?? true) columnFocus(page)?.focus();
  });
  useLayoutEffect(() => {
    if (measured) takeFocus();
  }, [measured, place]);

  const leave = useEffectEvent((event: globalThis.KeyboardEvent) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    if (event.target instanceof Element && event.target.closest(typing)) return;
    if (document.querySelector(covering)) return;
    const shown = root.current && column(root.current, "detail");
    if (shown && (canClose?.(shown) ?? true)) onClose();
  });
  useEffect(() => {
    if (!open) return;
    const listen = (event: globalThis.KeyboardEvent) => leave(event);
    window.addEventListener("keydown", listen);
    return () => window.removeEventListener("keydown", listen);
  }, [open]);

  const max = room ? Math.max(widths.min, room - detailMinWidth) : Number.MAX_SAFE_INTEGER;
  const preferred = columnWidth(width, widths.default, 520, size?.windowWidth ?? 0);
  const shownWidth = clamp(preferred, widths.min, max);
  return (
    <ListBeside.Provider value={wide}>
      <div ref={root} className="flex min-h-0 min-w-0 flex-1">
        {listUsed.current && (
          <div
            data-column="list"
            hidden={!listShown}
            style={wide ? { width: shownWidth } : undefined}
            className={cx(
              listShown && "flex",
              "min-h-0 min-w-0 flex-col",
              wide ? "shrink-0 border-r border-line" : "flex-1",
            )}
          >
            {list}
          </div>
        )}
        {wide && (
          <ResizeHandle
            label={`Resize ${name}`}
            orientation="vertical"
            edge="trailing"
            value={shownWidth}
            min={widths.min}
            max={max}
            onResize={(next, done) =>
              onWidthChange(manualWidth(next, widths.default, size?.windowWidth ?? 0), done)
            }
            onReset={() => onWidthChange(widths.default, true)}
          />
        )}
        {measured && open && (
          <div
            data-column="detail"
            className="flex min-h-0 min-w-0 flex-1 flex-col overflow-auto wrap-anywhere"
          >
            {detail}
          </div>
        )}
        {previewed && (
          <div
            data-column="preview"
            className="flex min-h-0 min-w-0 flex-1 flex-col overflow-auto wrap-anywhere"
          >
            {previewed}
          </div>
        )}
        {wide && !open && !previewed && (
          <div className="flex min-w-0 flex-1 items-center justify-center p-6 text-center text-muted">
            {empty}
          </div>
        )}
      </div>
    </ListBeside.Provider>
  );
}
