import { useId, useRef, useState } from "react";
import { openSettings } from "../shell";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import { Dialog } from "../ui/Dialog";
import { Input } from "../ui/Input";
import { SegmentedControl } from "../ui/SegmentedControl";
import { Select } from "../ui/Select";
import { useMinuteClock } from "./minute-clock";
import { countSessions } from "./selection";
import { inAnHour, lengthUnits, ownSnooze, type LengthUnit } from "./snooze-times";
import { comingText, localDate } from "./time";

export const snoozeSetting = "Snooze choices";

const units = lengthUnits.map((unit) => ({ value: unit, label: unit }));

export function SnoozeDialog({
  count,
  close,
  snooze,
  finalFocus,
}: {
  count: number;
  close: () => void;
  snooze: (until: number) => void;
  finalFocus: () => HTMLElement | boolean;
}) {
  const form = useId();
  const line = useId();
  const field = useRef<HTMLInputElement>(null);
  const toSettings = useRef(false);
  const clock = useMinuteClock();
  const [checked, setChecked] = useState(Date.now);
  const [kind, setKind] = useState<"date" | "length">("date");
  const [date, setDate] = useState(() => localDate(inAnHour(Date.now())));
  const [length, setLength] = useState<{ count: string; unit: LengthUnit }>({
    count: "2",
    unit: "hours",
  });
  const own = kind === "date" ? ({ kind, date } as const) : ({ kind, ...length } as const);
  const now = Math.max(clock, checked);
  const result = ownSnooze(own, now);
  const refused = "refusal" in result;
  const told = { "aria-invalid": refused, "aria-describedby": line };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
      initialFocus={field}
      finalFocus={() => !toSettings.current && finalFocus()}
      title="Snooze until"
      description={count > 1 ? countSessions(count) : undefined}
      footer={
        <div className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-2">
          <Button
            variant="quiet"
            className="mr-auto -ml-4"
            onClick={() => {
              toSettings.current = true;
              close();
              openSettings("sessions", snoozeSetting);
            }}
          >
            Change the choices…
          </Button>
          <span className="flex gap-2">
            <Button onClick={close}>Cancel</Button>
            <Button type="submit" form={form} variant="primary" disabled={refused}>
              Snooze
            </Button>
          </span>
        </div>
      }
    >
      <form
        id={form}
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          const pressed = Date.now();
          const latest = ownSnooze(own, pressed);
          if ("refusal" in latest) setChecked(pressed);
          else snooze(latest.until);
        }}
      >
        <SegmentedControl
          aria-label="How to choose"
          className="self-start"
          options={[
            { value: "date", label: "Date and time" },
            { value: "length", label: "For a while" },
          ]}
          value={kind}
          onValueChange={(next) => {
            setChecked(Date.now());
            setKind(next);
          }}
        />
        {kind === "date" ? (
          <Input
            {...told}
            ref={field}
            type="datetime-local"
            aria-label="Date and time"
            className="w-auto! self-start"
            value={date}
            onChange={(event) => {
              setChecked(Date.now());
              setDate(event.target.value);
            }}
          />
        ) : (
          <div className="flex items-center gap-2">
            <Input
              {...told}
              inputMode="numeric"
              autoComplete="off"
              aria-label="How long"
              className="w-20! tabular-nums"
              value={length.count}
              onChange={(event) => {
                setChecked(Date.now());
                setLength({ ...length, count: event.target.value });
              }}
            />
            <Select
              aria-label="Unit"
              className="w-32!"
              items={units}
              value={length.unit}
              onValueChange={(unit) => {
                setChecked(Date.now());
                setLength({ ...length, unit });
              }}
            />
          </div>
        )}
        <p
          id={line}
          role="status"
          className={cx("text-small", refused ? "text-error" : "text-muted")}
        >
          {refused ? result.refusal : `Comes back ${comingText(result.until, now)}`}
        </p>
      </form>
    </Dialog>
  );
}
