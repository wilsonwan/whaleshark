import { untilWoken } from "@whaleshark/protocol";
import { useState } from "react";
import { useSavedSetting } from "../saved-settings";
import { MenuItem } from "../ui/Menu";
import { useSource } from "./data";
import type { Session } from "./model";
import {
  canWaitForPerson,
  chooseTime,
  chooseTimeName,
  snoozeChoices,
  snoozeUntil,
  untilWokenName,
  type SnoozeUntil,
} from "./snooze-times";

/** What every Snooze menu holds. */
export function SnoozeItems({
  sessions,
  disabled = false,
  snooze,
}: {
  sessions: readonly Session[];
  disabled?: boolean;
  snooze: (until: SnoozeUntil) => void;
}) {
  const source = useSource();
  const [times] = useSavedSetting("sessions.snoozeTimes");
  const [now, setNow] = useState(Date.now);
  return (
    <>
      {snoozeChoices(times, now).map(({ time, name, when }) => (
        <MenuItem
          key={JSON.stringify(time)}
          disabled={disabled}
          aria-label={`${name}, ${when}`}
          end={<span className="tabular-nums">{when}</span>}
          onClick={(event) => {
            const pressed = Date.now();
            const until = snoozeUntil(time, pressed);
            if (until !== undefined) return snooze(until);
            event.preventBaseUIHandler();
            setNow(pressed);
          }}
        >
          {name}
        </MenuItem>
      ))}
      {canWaitForPerson(source, sessions) && (
        <MenuItem disabled={disabled} onClick={() => snooze(untilWoken)}>
          {untilWokenName}
        </MenuItem>
      )}
      <MenuItem disabled={disabled} onClick={() => snooze(chooseTime)}>
        {chooseTimeName}
      </MenuItem>
    </>
  );
}
