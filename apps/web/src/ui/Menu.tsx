import { Menu as BaseMenu } from "@base-ui/react/menu";
import { Check } from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import { cx, disabledLook, inlineIcon } from "./classes";
import { KeyHint } from "./KeyHint";

export interface MenuProps {
  /** The control that opens the menu. It must spread the props it receives onto its element. */
  trigger: ReactElement;
  children: ReactNode;
  align?: "start" | "center" | "end";
}

export function Menu({ trigger, children, align = "start" }: MenuProps) {
  return (
    <BaseMenu.Root>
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
