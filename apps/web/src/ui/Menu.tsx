import { Menu as BaseMenu } from "@base-ui/react/menu";
import { Check, ChevronRight } from "lucide-react";
import { useId, useRef, type ReactElement, type ReactNode } from "react";
import { cx, disabledLook, inlineIcon } from "./classes";
import { KeyHint } from "./KeyHint";
import { noted, noteReturnedFocus } from "./returned-focus";

export interface MenuProps {
  /** The control that opens the menu. It must spread the props it receives onto its element. */
  trigger: ReactElement;
  children: ReactNode;
  align?: "start" | "center" | "end";
  /** Makes room for items with a `detail`. */
  wide?: boolean;
  disabled?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Where focus goes when the menu closes. False leaves it alone. The trigger by default. */
  finalFocus?: () => HTMLElement | boolean;
}

/** Gives the focus back to the trigger, unless an item of the menu opened a dialog. */
export const unlessInDialog = () => !document.activeElement?.closest('[role="dialog"]');

const popup = "floating-layer min-w-52 overflow-y-auto rounded-card p-1";

const widest = (wide: boolean) =>
  wide ? "max-w-[min(var(--available-width),--spacing(144))]" : "max-w-80";

type PopupKey = Parameters<NonNullable<BaseMenu.Popup.Props["onKeyDown"]>>[0];

/**
 * In a menu with an item that has a `letter`, a letter presses its item. Base UI would move the
 * highlight to the next label that begins with it.
 */
function pressLetter(event: PopupKey) {
  const menu = event.currentTarget;
  if (event.key.length !== 1 || event.key === " ") return;
  if (event.ctrlKey || event.altKey || event.metaKey || event.nativeEvent.isComposing) return;
  if (!(event.target instanceof Node && menu.contains(event.target))) return;
  const items = [...menu.querySelectorAll<HTMLElement>("[data-letter]")];
  if (!items.length) return;
  event.preventDefault();
  event.preventBaseUIHandler();
  const item = items.find(({ dataset }) => dataset.letter === event.key.toUpperCase());
  if (item && !item.hasAttribute("data-disabled")) item.click();
}

export function Menu({
  trigger,
  children,
  align = "start",
  wide = false,
  disabled = false,
  open,
  onOpenChange,
  finalFocus,
}: MenuProps) {
  const opener = useRef<HTMLButtonElement>(null);
  return (
    <BaseMenu.Root
      disabled={disabled}
      open={open}
      onOpenChange={(next) => {
        if (!next) noteReturnedFocus(opener.current);
        onOpenChange?.(next);
      }}
    >
      <BaseMenu.Trigger ref={opener} render={trigger} />
      <BaseMenu.Portal>
        <BaseMenu.Positioner sideOffset={4} align={align} className="z-50 outline-none">
          <BaseMenu.Popup
            finalFocus={finalFocus && noted(finalFocus)}
            onKeyDown={pressLetter}
            className={cx(popup, "max-h-(--available-height)", widest(wide))}
          >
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
  anchor: Element | { getBoundingClientRect: () => DOMRect } | null;
  finalFocus: () => HTMLElement | boolean;
  /** Makes room for items with a long `end`. */
  wide?: boolean;
  children: ReactNode;
}

export function AnchoredMenu({
  open,
  onClose,
  anchor,
  finalFocus,
  wide = false,
  children,
}: AnchoredMenuProps) {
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
          collisionAvoidance={{ side: "shift", align: "shift" }}
          className="z-50 outline-none"
        >
          <BaseMenu.Popup
            finalFocus={noted(finalFocus)}
            onKeyDown={pressLetter}
            className={cx(popup, "max-h-[calc(100dvh-10px)]", widest(wide))}
          >
            {children}
          </BaseMenu.Popup>
        </BaseMenu.Positioner>
      </BaseMenu.Portal>
    </BaseMenu.Root>
  );
}

const itemLook = cx(
  "flex min-h-9 cursor-default items-center gap-2.5 rounded-row px-2.5 text-ui outline-none select-none",
  "data-highlighted:bg-hover",
  inlineIcon,
);
const item = cx(itemLook, disabledLook);

function ItemBody({
  lead,
  hint,
  detail,
  end,
  faded = false,
  children,
}: {
  lead: ReactNode;
  hint?: string;
  end?: ReactNode;
  detail?: ReactNode;
  /** Fades all but the `detail`. */
  faded?: boolean;
  children: ReactNode;
}) {
  const fade = faded && "opacity-45";
  return (
    <>
      <span className={cx("flex size-4 shrink-0 text-muted", fade)}>{lead}</span>
      {detail ? (
        <span className="flex min-w-0 flex-1 flex-col py-1.5">
          <span className={cx("truncate", fade)}>{children}</span>
          <span className="text-small text-muted">{detail}</span>
        </span>
      ) : (
        <span className="min-w-0 flex-1 truncate">{children}</span>
      )}
      {end ? <span className={cx("ml-3 shrink-0 text-muted", fade)}>{end}</span> : null}
      {hint ? <KeyHint className={cx("ml-3", fade)}>{hint}</KeyHint> : null}
    </>
  );
}

export interface MenuItemProps extends Omit<BaseMenu.Item.Props, "className" | "children"> {
  icon?: ReactNode;
  /** A keyboard shortcut shown at the end of the item. */
  hint?: string;
  /** A capital letter that presses the item while the menu is open. It is shown at the end. */
  letter?: string;
  /** A second line under the label, in smaller, muted text. */
  detail?: ReactNode;
  /** Why the item cannot be used now. It is off for as long as there is a reason, and shows it. */
  refusal?: string | undefined;
  /** A short muted word or figure at the end of the item. */
  end?: ReactNode;
  children: ReactNode;
}

export function MenuItem({
  icon,
  hint,
  letter,
  detail,
  refusal,
  end,
  children,
  disabled,
  ...props
}: MenuItemProps) {
  return (
    <BaseMenu.Item
      {...props}
      disabled={disabled || refusal !== undefined}
      data-letter={letter}
      aria-keyshortcuts={letter}
      className={refusal === undefined ? item : itemLook}
    >
      <ItemBody
        lead={icon}
        hint={hint}
        detail={refusal ?? detail}
        end={end}
        faded={refusal !== undefined}
      >
        {children}
      </ItemBody>
      {letter ? (
        <span aria-hidden className="flex">
          <KeyHint className="min-w-5 justify-center">{letter}</KeyHint>
        </span>
      ) : null}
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

/** One choice of a few, which stays open so that the effect can be seen. */
export function MenuChoice<Value extends string>({
  label,
  options,
  value,
  disabled,
  onChange,
}: {
  label: string;
  /** `detail` is a second line under the label, in smaller, muted text. */
  options: readonly {
    value: Value;
    label: string;
    detail?: string;
    /** A short muted word or figure at the end. */
    end?: string;
    disabled?: boolean;
  }[];
  /** Undefined when none is chosen. */
  value: Value | undefined;
  disabled?: boolean;
  onChange: (value: Value) => void;
}) {
  const id = useId();
  return (
    <BaseMenu.RadioGroup
      aria-label={label}
      disabled={disabled}
      value={value ?? null}
      onValueChange={(next: Value | null) => next !== null && onChange(next)}
    >
      {options.map((option) => (
        <BaseMenu.RadioItem
          key={option.value}
          value={option.value}
          disabled={option.disabled}
          className={item}
          aria-label={option.detail && option.label}
          aria-describedby={option.detail && `${id}-${option.value}`}
        >
          <ItemBody
            lead={
              <BaseMenu.RadioItemIndicator className="flex text-accent">
                <Check />
              </BaseMenu.RadioItemIndicator>
            }
            detail={option.detail && <span id={`${id}-${option.value}`}>{option.detail}</span>}
            end={option.end}
          >
            {option.label}
          </ItemBody>
        </BaseMenu.RadioItem>
      ))}
    </BaseMenu.RadioGroup>
  );
}

export function MenuGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <BaseMenu.Group>
      <BaseMenu.GroupLabel className="px-2.5 pt-2 pb-1 text-small text-muted">
        {label}
      </BaseMenu.GroupLabel>
      {children}
    </BaseMenu.Group>
  );
}

export function MenuSeparator() {
  return <BaseMenu.Separator className="mx-2.5 my-1 h-px bg-line first:hidden" />;
}

export function MenuSubmenu({
  label,
  icon,
  end,
  disabled,
  children,
}: {
  label: string;
  icon?: ReactNode;
  /** A short muted word at the end, such as what is chosen in it. */
  end?: ReactNode;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <BaseMenu.SubmenuRoot>
      <BaseMenu.SubmenuTrigger disabled={disabled} className={cx(item, "data-popup-open:bg-hover")}>
        <span className="flex size-4 shrink-0 text-muted">{icon}</span>
        <span className="flex-1 shrink-0 whitespace-nowrap">{label}</span>
        {end ? <span className="ml-3 min-w-0 truncate text-muted">{end}</span> : null}
        <ChevronRight className="shrink-0 text-muted" />
      </BaseMenu.SubmenuTrigger>
      <BaseMenu.Portal>
        <BaseMenu.Positioner sideOffset={4} alignOffset={-4} className="z-50 outline-none">
          <BaseMenu.Popup
            className={cx(
              popup,
              "max-h-(--available-height) max-w-[min(var(--available-width),--spacing(80))]",
            )}
          >
            {children}
          </BaseMenu.Popup>
        </BaseMenu.Positioner>
      </BaseMenu.Portal>
    </BaseMenu.SubmenuRoot>
  );
}
