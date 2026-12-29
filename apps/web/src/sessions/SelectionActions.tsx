import {
  AlarmClock,
  Archive,
  ArchiveRestore,
  Ellipsis,
  MailOpen,
  Pin,
  PinOff,
  Sun,
  X,
} from "lucide-react";
import { IconButton } from "../ui/IconButton";
import { Menu, MenuItem, MenuSubmenu, unlessInDialog } from "../ui/Menu";
import type { Session } from "./model";
import { actionNames, countSessions, type SelectionAction } from "./selection";
import { SnoozeItems } from "./SnoozeItems";
import type { SnoozeUntil } from "./snooze-times";

export interface SelectionActionsProps {
  count: number;
  archiving: number;
  applicable: Record<SelectionAction, readonly Session[]>;
  busy: boolean;
  act: (action: SelectionAction, until?: SnoozeUntil) => void;
}

const icons = {
  pin: Pin,
  unpin: PinOff,
  "mark as read": MailOpen,
  snooze: AlarmClock,
  wake: Sun,
  archive: Archive,
  unarchive: ArchiveRestore,
};

function command(props: SelectionActionsProps, action: SelectionAction) {
  const eligible = action === "archive" ? props.archiving : props.applicable[action].length;
  const Icon = icons[action];
  return {
    label: actionNames[action],
    icon: <Icon />,
    disabled: props.busy || !eligible,
    count: eligible === props.count ? undefined : eligible,
  };
}

export function SelectionMenuItems(props: SelectionActionsProps) {
  const item = (action: SelectionAction) => {
    const { count, label, ...settings } = command(props, action);
    const name = count === undefined ? label : `${label} (${count})`;
    return action === "snooze" ? (
      <MenuSubmenu label={name} {...settings}>
        <SnoozeItems
          sessions={props.applicable.snooze}
          snooze={(until) => props.act("snooze", until)}
        />
      </MenuSubmenu>
    ) : (
      <MenuItem {...settings} onClick={() => props.act(action)}>
        {name}
      </MenuItem>
    );
  };
  return (
    <>
      {item("pin")}
      {item("unpin")}
      {item("mark as read")}
      {item("snooze")}
      {item("wake")}
      {item("archive")}
      {item("unarchive")}
    </>
  );
}

export function SelectionBar({
  onClear,
  ...actions
}: SelectionActionsProps & { onClear: () => void }) {
  const { count, applicable, act } = actions;
  const button = (action: SelectionAction) => {
    const { count: affected, label, icon, disabled } = command(actions, action);
    const detail = affected === undefined ? undefined : countSessions(affected);
    const control = (
      <IconButton
        label={label}
        tooltip={detail ? label + " · " + detail : label}
        aria-description={detail}
        disabled={disabled}
        className={
          affected !== undefined && affected >= 100
            ? "h-9 w-full min-w-7 flex-col"
            : "h-9 w-full min-w-7 gap-1"
        }
        icon={
          <>
            {icon}
            {affected !== undefined && <span className="text-meta tabular-nums">{affected}</span>}
          </>
        }
        onClick={action === "snooze" ? undefined : () => act(action)}
      />
    );
    return action === "snooze" ? (
      <Menu align="end" finalFocus={unlessInDialog} trigger={control}>
        <SnoozeItems sessions={applicable.snooze} snooze={(until) => act("snooze", until)} />
      </Menu>
    ) : (
      control
    );
  };
  return (
    <div
      role="toolbar"
      aria-label="Selected sessions"
      onKeyDownCapture={(event) => {
        if (
          event.key !== "Escape" ||
          !(event.target instanceof Element) ||
          !event.currentTarget.contains(event.target) ||
          event.target.closest('[aria-expanded="true"]')
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        onClear();
      }}
      className="mx-2 mb-1 shrink-0 rounded-card border border-accent-border bg-accent-soft p-0.5 text-small"
    >
      <div className="flex items-center pl-2">
        <span role="status" className="min-w-0 flex-1 truncate" title={countSessions(count)}>
          {count} selected
        </span>
        <Menu
          align="end"
          finalFocus={unlessInDialog}
          trigger={<IconButton label="More" icon={<Ellipsis />} />}
        >
          <SelectionMenuItems {...actions} />
        </Menu>
        <IconButton label="Clear selection" shortcut="Esc" icon={<X />} onClick={onClear} />
      </div>
      <div className="grid grid-cols-4">
        {button(!applicable.pin.length && applicable.unpin.length ? "unpin" : "pin")}
        {button("mark as read")}
        {button("snooze")}
        {button(
          applicable.unarchive.length ? "unarchive" : applicable.wake.length ? "wake" : "archive",
        )}
      </div>
    </div>
  );
}
