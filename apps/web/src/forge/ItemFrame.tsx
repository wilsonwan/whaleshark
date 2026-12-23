import { Ellipsis, Pencil } from "lucide-react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal, flushSync } from "react-dom";
import { IconButton } from "../ui/IconButton";
import { Tabs } from "../ui/Tabs";
import type { ForgeView } from "./navigation";
import { useForge } from "./reads";

export interface ItemSlots {
  primary: HTMLElement | null;
  more: HTMLElement | null;
  meta?: HTMLElement | null;
  /** The end of the activity, while it shows. */
  comment?: HTMLElement | null;
  setComment?: (element: HTMLElement | null) => void;
  claimPrimary: (claimed: boolean) => void;
}
export const ItemSlots = createContext<ItemSlots | null>(null);

/** Renders its children in the item header's slot when there is one, otherwise in place. */
export function Slot({ to, children }: { to: "primary" | "more" | "meta"; children: ReactNode }) {
  const slots = useContext(ItemSlots);
  const target = slots?.[to];
  const claim = slots?.claimPrimary;
  const claimed = to === "primary" && !!children;
  useEffect(() => {
    if (!claim || !claimed) return;
    claim(true);
    return () => claim(false);
  }, [claim, claimed]);
  if (!slots) return children;
  return target ? createPortal(children, target) : null;
}

/** A form about the whole item. A comment is written at the end of the activity while that shows. */
export function FormPlace({ comment, children }: { comment: boolean; children: ReactNode }) {
  const slot = useContext(ItemSlots)?.comment;
  return comment && slot ? createPortal(children, slot) : children;
}

export type EditField = "reviewers" | "assignees" | "labels" | "milestone" | "subIssue";
export interface ItemEdits {
  disabled?: boolean;
  login?: string;
  edit?: Partial<Record<EditField, () => void>>;
  rerunFailed?: (run: string) => void;
  /** Opens the comment form. */
  comment?: () => void;
}
export const ItemEdits = createContext<ItemEdits>({});

const moves: Record<string, (all: HTMLElement[], at: number) => number> = {
  ArrowDown: (all, at) => (at + 1) % all.length,
  ArrowUp: (all, at) => (at < 0 ? all.length - 1 : (at - 1 + all.length) % all.length),
  Home: () => 0,
  End: (all) => all.length - 1,
};

export function MoreActions({
  register,
  children,
}: {
  register: (panel: HTMLElement | null) => void;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement | null>(null);
  const attach = useCallback(
    (element: HTMLDivElement | null) => {
      panel.current = element;
      register(element);
    },
    [register],
  );
  const items = () =>
    [...(panel.current?.querySelectorAll<HTMLElement>("button,a[href]") ?? [])].filter(
      (item) => !item.matches(":disabled") && !item.closest("[hidden]"),
    );
  const show = (focus: "first" | "last") => {
    flushSync(() => setOpen(true));
    const all = items();
    (focus === "first" ? all[0] : all.at(-1))?.focus();
  };
  const keyDown = useEffectEvent((e: KeyboardEvent) => {
    if (e.key === "Escape" && open) {
      e.stopPropagation();
      setOpen(false);
      trigger.current?.focus();
      return;
    }
    const move = moves[e.key];
    if (!move) return;
    e.preventDefault();
    if (!open) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp")
        show(e.key === "ArrowDown" ? "first" : "last");
      return;
    }
    const all = items();
    if (all.length > 0) all[move(all, all.indexOf(document.activeElement as HTMLElement))]?.focus();
  });
  const focusOut = useEffectEvent((e: FocusEvent) => {
    if (!root.current?.contains(e.relatedTarget as Node | null)) setOpen(false);
  });
  const chosen = useEffectEvent((e: MouseEvent) => {
    if (!(e.target as HTMLElement).closest("button,a")) return;
    setOpen(false);
    trigger.current?.focus();
  });
  useEffect(() => {
    const element = root.current;
    const inPanel = panel.current;
    if (!element || !inPanel) return;
    const onKey = (e: KeyboardEvent) => keyDown(e);
    const onOut = (e: FocusEvent) => focusOut(e);
    const onClick = (e: MouseEvent) => chosen(e);
    element.addEventListener("keydown", onKey);
    element.addEventListener("focusout", onOut);
    inPanel.addEventListener("click", onClick, true);
    return () => {
      element.removeEventListener("keydown", onKey);
      element.removeEventListener("focusout", onOut);
      inPanel.removeEventListener("click", onClick, true);
    };
  }, []);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);
  return (
    <div ref={root} className="relative">
      <IconButton
        ref={trigger}
        label="More actions"
        icon={<Ellipsis />}
        aria-expanded={open}
        aria-controls={id}
        onClick={(e) => {
          if (open) setOpen(false);
          else if (e.detail === 0) show("first");
          else setOpen(true);
        }}
      />
      <div
        id={id}
        ref={attach}
        role="group"
        aria-label="More actions"
        hidden={!open}
        className={
          "flex floating-layer absolute top-full left-0 z-50 mt-1 min-w-52 flex-col rounded-card p-1 @lg:right-0 @lg:left-auto" +
          " [&>*+*]:mt-1 [&>*+*]:border-t [&>*+*]:border-line [&>*+*]:pt-1 [&>*:empty]:hidden" +
          " [&_a]:flex [&_a]:h-7 [&_a]:items-center [&_a]:rounded-mark [&_a]:px-2 [&_a]:text-small [&_a:hover]:bg-hover" +
          " [&_button]:h-7 [&_button]:w-full [&_button]:justify-start [&_button]:border-0 [&_button]:bg-transparent [&_button]:px-2 [&_button]:font-normal"
        }
      >
        {children}
      </div>
    </div>
  );
}

export function DetailSection({
  title,
  empty = false,
  edit,
  children,
}: {
  title: string;
  /** Says "None" beside the title in place of the content. */
  empty?: boolean;
  edit?: { label: string; run?: () => void; disabled?: boolean; icon?: ReactNode };
  children?: ReactNode;
}) {
  return (
    <section aria-label={title} className="flex min-w-0 flex-col gap-1">
      <h3 className="flex min-h-7 items-center gap-2 text-small text-muted">
        {title}
        {empty && <span>None</span>}
        {edit?.run && (
          <IconButton
            label={edit.label}
            className="ml-auto"
            icon={edit.icon ?? <Pencil />}
            disabled={edit.disabled}
            onClick={edit.run}
          />
        )}
      </h3>
      {!empty && children}
    </section>
  );
}

const sections = new WeakMap<ForgeView, string>();

export interface ItemTab {
  value: string;
  label: string;
  count?: number;
  panel: ReactNode;
}
export function ItemTabs({
  label,
  tabs,
  end,
}: {
  label: string;
  tabs: ItemTab[];
  end?: ReactNode;
}) {
  const { view } = useForge();
  const remembered = sections.get(view);
  return (
    <Tabs
      aria-label={label}
      defaultValue={tabs.some((t) => t.value === remembered) ? remembered : tabs[0]?.value}
      onValueChange={(value) => sections.set(view, value)}
      segmented
      className="gap-4"
      end={end && <span className="ml-auto text-small">{end}</span>}
      tabs={tabs.map((t) => ({
        value: t.value,
        name: t.label,
        label: (
          <>
            {t.label}
            {t.count !== undefined && (
              <span className="ml-1 font-normal text-muted">{t.count}</span>
            )}
          </>
        ),
        panel: t.panel,
      }))}
    />
  );
}

export function ItemColumns({ main, aside }: { main: ReactNode; aside: ReactNode }) {
  return (
    <div className="grid gap-x-12 gap-y-5 @3xl:grid-cols-[minmax(0,1fr)_14rem]">
      <div className="flex max-w-215 min-w-0 flex-col gap-4">{main}</div>
      <aside
        aria-label="Details"
        className="grid min-w-0 grid-cols-[repeat(auto-fill,minmax(11rem,1fr))] content-start gap-x-6 gap-y-3 border-t border-line pt-3 @3xl:grid-cols-1 @3xl:border-t-0 @3xl:pt-0"
      >
        {aside}
      </aside>
    </div>
  );
}
