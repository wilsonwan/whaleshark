import { Ellipsis, Pencil } from "lucide-react";
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { IconButton } from "../ui/IconButton";
import { Tabs } from "../ui/Tabs";
import type { ForgeView } from "./navigation";
import { useForge } from "./reads";

export interface ItemSlots {
  primary: HTMLElement | null;
  more: HTMLElement | null;
  claimPrimary: (claimed: boolean) => void;
}
export const ItemSlots = createContext<ItemSlots | null>(null);

/** Renders its children in the item header's slot when there is one, otherwise in place. */
export function Slot({ to, children }: { to: "primary" | "more"; children: ReactNode }) {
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

export type EditField = "reviewers" | "assignees" | "labels" | "milestone" | "subIssue";
export interface ItemEdits {
  disabled?: boolean;
  login?: string;
  edit?: Partial<Record<EditField, () => void>>;
  rerunFailed?: (run: string) => void;
}
export const ItemEdits = createContext<ItemEdits>({});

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
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);
  return (
    <div
      ref={root}
      className="relative"
      onKeyDown={(e) => {
        if (e.key === "Escape" && open) {
          e.stopPropagation();
          setOpen(false);
          trigger.current?.focus();
        }
      }}
      onBlur={(e) => {
        if (!root.current?.contains(e.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <IconButton
        ref={trigger}
        label="More actions"
        icon={<Ellipsis />}
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
      />
      <div
        id={id}
        ref={register}
        role="group"
        aria-label="More actions"
        hidden={!open}
        className={
          "flex floating-layer absolute top-full left-0 z-50 mt-1 min-w-52 flex-col rounded-md p-1 @2xl:right-0 @2xl:left-auto" +
          " [&>*+*]:mt-1 [&>*+*]:border-t [&>*+*]:border-line [&>*+*]:pt-1 [&>*:empty]:hidden" +
          " [&_a]:flex [&_a]:h-7 [&_a]:items-center [&_a]:rounded-sm [&_a]:px-2 [&_a]:text-small [&_a:hover]:bg-hover" +
          " [&_button]:h-7 [&_button]:w-full [&_button]:justify-start [&_button]:border-0 [&_button]:bg-transparent [&_button]:px-2 [&_button]:font-normal"
        }
        onClickCapture={(e) => {
          if ((e.target as HTMLElement).closest("button,a")) {
            setOpen(false);
            trigger.current?.focus();
          }
        }}
      >
        {children}
      </div>
    </div>
  );
}

export function DetailSection({
  title,
  edit,
  children,
}: {
  title: string;
  edit?: { label: string; run?: () => void; disabled?: boolean; icon?: ReactNode };
  children: ReactNode;
}) {
  return (
    <section aria-label={title} className="flex flex-col gap-1.5 border-b border-line pb-3">
      <h3 className="flex items-center justify-between text-small font-medium text-muted">
        {title}
        {edit?.run && (
          <IconButton
            label={edit.label}
            icon={edit.icon ?? <Pencil />}
            disabled={edit.disabled}
            onClick={edit.run}
          />
        )}
      </h3>
      {children}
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
    <div className="grid gap-6 @3xl:grid-cols-[minmax(0,1fr)_16rem]">
      <div className="flex min-w-0 flex-col gap-4">{main}</div>
      <aside aria-label="Details" className="flex min-w-0 flex-col gap-3">
        {aside}
      </aside>
    </div>
  );
}
