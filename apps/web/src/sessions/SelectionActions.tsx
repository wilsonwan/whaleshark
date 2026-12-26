import { AlarmClock, Archive, MailOpen, Pin, PinOff, X } from "lucide-react";
import { IconButton } from "../ui/IconButton";
import { Menu, MenuItem, MenuSubmenu } from "../ui/Menu";
import { useSource } from "./data";
import type { Session } from "./model";
import { snoozeChoices } from "./RowMenu";
import { countSessions, type SelectionAction } from "./selection";

export interface SelectionActionsProps {
  applicable: Record<SelectionAction, readonly Session[]>;
  busy: boolean;
  act: (action: SelectionAction, until?: number) => void;
}

function pinning({ applicable }: SelectionActionsProps) {
  return applicable.pin.length || !applicable.unpin.length
    ? ({ action: "pin", label: "Pin", icon: <Pin /> } as const)
    : ({ action: "unpin", label: "Unpin", icon: <PinOff /> } as const);
}

function SnoozeItems({ act, applicable }: Pick<SelectionActionsProps, "act" | "applicable">) {
  return snoozeChoices(useSource(), applicable.snooze).map((choice) => (
    <MenuItem key={choice.label} onClick={() => act("snooze", choice.until(Date.now()))}>
      {choice.label}
    </MenuItem>
  ));
}

export function SelectionMenuItems(props: SelectionActionsProps) {
  const { applicable, busy, act } = props;
  const pin = pinning(props);
  const off = (action: SelectionAction) => busy || !applicable[action].length;
  return (
    <>
      <MenuItem icon={pin.icon} disabled={off(pin.action)} onClick={() => act(pin.action)}>
        {pin.label}
      </MenuItem>
      <MenuItem
        icon={<MailOpen />}
        disabled={off("mark as read")}
        onClick={() => act("mark as read")}
      >
        Mark as read
      </MenuItem>
      <MenuSubmenu label="Snooze" icon={<AlarmClock />} disabled={off("snooze")}>
        <SnoozeItems act={act} applicable={applicable} />
      </MenuSubmenu>
      <MenuItem icon={<Archive />} disabled={off("archive")} onClick={() => act("archive")}>
        Archive
      </MenuItem>
    </>
  );
}

export function SelectionBar({
  count,
  onClear,
  ...actions
}: SelectionActionsProps & { count: number; onClear: () => void }) {
  const { applicable, busy, act } = actions;
  const pin = pinning(actions);
  const off = (action: SelectionAction) => busy || !applicable[action].length;
  return (
    <div
      role="toolbar"
      aria-label="Selected sessions"
      className="mx-2 mb-1 flex shrink-0 items-center rounded-card border border-accent-border bg-accent-soft py-0.5 pr-0.5 pl-2.5 text-small"
    >
      <span role="status" className="min-w-0 flex-1 truncate" title={countSessions(count)}>
        {count} selected
      </span>
      <IconButton
        label={pin.label}
        icon={pin.icon}
        disabled={off(pin.action)}
        onClick={() => act(pin.action)}
      />
      <IconButton
        label="Mark as read"
        icon={<MailOpen />}
        disabled={off("mark as read")}
        onClick={() => act("mark as read")}
      />
      <Menu
        align="end"
        trigger={<IconButton label="Snooze" icon={<AlarmClock />} disabled={off("snooze")} />}
      >
        <SnoozeItems act={act} applicable={applicable} />
      </Menu>
      <IconButton
        label="Archive"
        icon={<Archive />}
        disabled={off("archive")}
        onClick={() => act("archive")}
      />
      <IconButton label="Clear selection" shortcut="Esc" icon={<X />} onClick={onClear} />
    </div>
  );
}
