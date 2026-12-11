import { Menu as BaseMenu } from "@base-ui/react/menu";
import { Check, ChevronRight } from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import { cx, disabledLook, inlineIcon } from "./classes";
import { KeyHint } from "./KeyHint";

export interface MenuProps {
  /** The control that opens the menu. It must spread the props it receives onto its element. */
  trigger: ReactElement;
  children: ReactNode;
  align?: "start" | "center" | "end";
  /** Makes the menu controlled. It is open when true. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

export function Menu({ trigger, children, align = "start", open, onOpenChange }: MenuProps) {
  return (
    <BaseMenu.Root
      open={open}
      onOpenChange={onOpenChange ? (next) => onOpenChange(next) : undefined}
    >
      <BaseMenu.Trigger render={trigger} />
      <BaseMenu.Portal>
        <BaseMenu.Positioner sideOffset={4} align={align} className="z-50 outline-none">
          <BaseMenu.Popup className="floating-layer max-w-80 min-w-48 rounded-md p-1">
            {children}
          </BaseMenu.Popup>
        </BaseMenu.Positioner>
      </BaseMenu.Portal>
    </BaseMenu.Root>
  );
}

export interface AnchoredMenuProps {
  open: boolean;
  /** Called when the menu asks to close: on Escape, a click outside or a chosen item. */
  onClose: () => void;
  /** What the menu sits against: an element, or a point such as the pointer. */
  anchor: Element | { getBoundingClientRect: () => DOMRect } | null;
  /** Where focus goes when the menu closes. */
  finalFocus: () => HTMLElement | boolean;
  children: ReactNode;
}

/** A menu with no trigger of its own, opened against an anchor, as on right-click. */
export function AnchoredMenu({ open, onClose, anchor, finalFocus, children }: AnchoredMenuProps) {
  return (
    <BaseMenu.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <BaseMenu.Portal>
        <BaseMenu.Positioner
          anchor={anchor}
          side="bottom"
          align="start"
          sideOffset={2}
          className="z-50 outline-none"
        >
          <BaseMenu.Popup
            finalFocus={finalFocus}
            className="floating-layer max-w-80 min-w-48 rounded-md p-1"
          >
            {children}
          </BaseMenu.Popup>
        </BaseMenu.Positioner>
      </BaseMenu.Portal>
    </BaseMenu.Root>
  );
}

const item = cx(
  "flex h-7 cursor-default items-center gap-2 rounded-sm px-2 text-small outline-none select-none",
  "data-highlighted:bg-hover",
  inlineIcon,
  disabledLook,
);

function ItemBody({
  lead,
  hint,
  children,
}: {
  lead: ReactNode;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <>
      <span className="flex size-3.5 shrink-0 text-muted">{lead}</span>
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {hint ? <KeyHint className="ml-3">{hint}</KeyHint> : null}
    </>
  );
}

export interface MenuItemProps extends Omit<BaseMenu.Item.Props, "className" | "children"> {
  icon?: ReactNode;
  /** A keyboard shortcut shown at the end of the item. */
  hint?: string;
  children: ReactNode;
}

export function MenuItem({ icon, hint, children, ...props }: MenuItemProps) {
  return (
    <BaseMenu.Item {...props} className={item}>
      <ItemBody lead={icon} hint={hint}>
        {children}
      </ItemBody>
    </BaseMenu.Item>
  );
}

export interface MenuCheckboxItemProps extends Omit<
  BaseMenu.CheckboxItem.Props,
  "className" | "children"
> {
  hint?: string;
  children: ReactNode;
}

export function MenuCheckboxItem({ hint, children, ...props }: MenuCheckboxItemProps) {
  return (
    <BaseMenu.CheckboxItem {...props} className={item}>
      <ItemBody
        lead={
          <BaseMenu.CheckboxItemIndicator className="flex text-accent">
            <Check />
          </BaseMenu.CheckboxItemIndicator>
        }
        hint={hint}
      >
        {children}
      </ItemBody>
    </BaseMenu.CheckboxItem>
  );
}

export function MenuGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <BaseMenu.Group>
      <BaseMenu.GroupLabel className="px-2 pt-1.5 pb-1 text-micro text-subtle uppercase">
        {label}
      </BaseMenu.GroupLabel>
      {children}
    </BaseMenu.Group>
  );
}

export function MenuSeparator() {
  return <BaseMenu.Separator className="-mx-1 my-1 h-px bg-line" />;
}

/** An item that opens a nested menu. */
export function MenuSubmenu({
  label,
  icon,
  children,
}: {
  label: string;
  icon?: ReactNode;
  children: ReactNode;
}) {
  return (
    <BaseMenu.SubmenuRoot>
      <BaseMenu.SubmenuTrigger className={cx(item, "data-popup-open:bg-hover")}>
        <ItemBody lead={icon}>{label}</ItemBody>
        <ChevronRight className="text-muted" />
      </BaseMenu.SubmenuTrigger>
      <BaseMenu.Portal>
        <BaseMenu.Positioner sideOffset={4} alignOffset={-4} className="z-50 outline-none">
          <BaseMenu.Popup className="floating-layer max-w-80 min-w-48 rounded-md p-1">
            {children}
          </BaseMenu.Popup>
        </BaseMenu.Positioner>
      </BaseMenu.Portal>
    </BaseMenu.SubmenuRoot>
  );
}
