import {
  maxSnoozeMinutes,
  savedSettings,
  snoozeDays,
  type SnoozeDay,
  type SnoozeTime,
} from "@whaleshark/protocol";
import { Plus, X } from "lucide-react";
import { useRef, useState } from "react";
import { useSavedSetting } from "../saved-settings";
import {
  chooseTimeName,
  comingText,
  lengthParts,
  lengthUnits,
  snoozeChoices,
  snoozeName,
  snoozeSetting,
  snoozeUntil,
  unitMinutes,
  untilWokenName,
  useMinuteClock,
  type LengthUnit,
} from "../sessions";
import { dayNames } from "../schedules";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { Input } from "../ui/Input";
import { Select } from "../ui/Select";
import { Stepper } from "../ui/Stepper";
import { SettingsRow } from "./SettingsGroup";

const { initial, max } = savedSettings["sessions.snoozeTimes"];
const added: SnoozeTime = { after: 30 };
const firstTime = "09:00";

type Kind = "after" | SnoozeDay;

const kinds: readonly { value: Kind; label: string }[] = [
  { value: "after", label: "After" },
  ...snoozeDays.map((day) => ({
    value: day,
    label: day === "today" ? "Today" : day === "tomorrow" ? "Tomorrow" : dayNames[day],
  })),
];
const units = lengthUnits.map((unit) => ({ value: unit, label: unit }));

interface Row {
  key: number;
  /** What is saved for it. */
  time: SnoozeTime;
  /** What its fields hold, which may not be allowed. */
  kind: Kind;
  count: number;
  unit: LengthUnit;
  at: string;
}

let keys = 0;

function rowOf(time: SnoozeTime): Row {
  const row = { key: keys++, time, count: 30, unit: "minutes" as const, at: firstTime };
  return "after" in time
    ? { ...row, kind: "after", ...lengthParts(time.after) }
    : { ...row, kind: time.day, at: time.at };
}

function timeOf({ kind, count, unit, at }: Row): SnoozeTime | { error: string } {
  if (kind !== "after") return at ? { day: kind, at } : { error: "Enter a time." };
  const after = count * unitMinutes[unit];
  return after > maxSnoozeMinutes ? { error: "Choose at most 365 days." } : { after };
}

const same = (a: readonly SnoozeTime[], b: readonly SnoozeTime[]) =>
  JSON.stringify(a) === JSON.stringify(b);

/** One less or more. Minutes go by five, except below five. */
function step({ count, unit }: Row, direction: -1 | 1) {
  const by = unit === "minutes" && (direction > 0 ? count >= 5 : count > 5) ? 5 : 1;
  const next = direction > 0 ? Math.floor(count / by + 1) * by : Math.ceil(count / by - 1) * by;
  return next < 1 || next * unitMinutes[unit] > maxSnoozeMinutes ? undefined : next;
}

function SnoozeRow({
  row,
  number,
  now,
  change,
  remove,
}: {
  row: Row;
  number: number;
  now: number;
  change: (row: Row) => void;
  remove: () => void;
}) {
  const time = timeOf(row);
  const error = "error" in time ? time.error : undefined;
  const until = "error" in time ? undefined : snoozeUntil(time, now);
  const name = `Choice ${number}`;
  return (
    <li
      role="group"
      aria-label={name}
      className="flex flex-wrap items-center gap-x-2 gap-y-1.5 border-t border-line py-1.5 first:border-t-0"
    >
      <Select
        aria-label={`${name}: when`}
        className="w-34!"
        items={kinds}
        value={row.kind}
        onValueChange={(kind) => change({ ...row, kind })}
      />
      {row.kind === "after" ? (
        <>
          <Stepper
            name={`${name}: length`}
            text={String(row.count)}
            smaller={step(row, -1)}
            larger={step(row, 1)}
            onValueChange={(count) => change({ ...row, count })}
          />
          <Select
            aria-label={`${name}: unit`}
            className="w-28!"
            items={units}
            value={row.unit}
            onValueChange={(unit) => change({ ...row, unit })}
          />
        </>
      ) : (
        <Input
          type="time"
          aria-label={`${name}: time`}
          aria-invalid={error !== undefined}
          className="w-auto! tabular-nums [&::-webkit-calendar-picker-indicator]:hidden"
          value={row.at}
          onChange={(event) => change({ ...row, at: event.target.value })}
        />
      )}
      <span className="ml-auto flex min-w-0 items-center gap-1 text-small">
        {"error" in time ? (
          <span role="alert" className="text-error">
            {time.error}
          </span>
        ) : (
          <span className="flex flex-wrap justify-end gap-x-2">
            <span>{snoozeName(time)}</span>
            <span className="text-muted tabular-nums">
              {until === undefined ? "Passed for today" : comingText(until, now)}
            </span>
          </span>
        )}
        <IconButton label={`Remove ${name.toLowerCase()}`} icon={<X />} onClick={remove} />
      </span>
    </li>
  );
}

/** The times that every Snooze menu offers, on all devices. */
export function SnoozeChoicesSetting() {
  const [saved, save] = useSavedSetting("sessions.snoozeTimes");
  const [rows, setRows] = useState(() => saved.map(rowOf));
  const list = useRef<HTMLUListElement>(null);
  const add = useRef<HTMLButtonElement>(null);
  const now = useMinuteClock();
  const times = rows.map(({ time }) => time);
  if (!same(times, saved)) setRows(saved.map(rowOf));
  const put = (next: Row[]) => {
    setRows(next);
    const nextTimes = next.map(({ time }) => time);
    if (!same(nextTimes, saved)) save(nextTimes);
  };
  const remove = (index: number) => {
    const others = [...(list.current?.children ?? [])].filter((_, at) => at !== index);
    const near = others[Math.min(index, others.length - 1)];
    (near?.querySelector<HTMLElement>(":scope > :last-child button") ?? add.current)?.focus();
    put(rows.filter((_, at) => at !== index));
  };
  const names = snoozeChoices(saved, now).map(({ name }) => name);
  return (
    <SettingsRow
      name={snoozeSetting}
      control={() =>
        !same(saved, initial) && (
          <Button
            size="small"
            onClick={() => {
              add.current?.focus();
              put(initial.map(rowOf));
            }}
          >
            Reset
          </Button>
        )
      }
      below={(id) => (
        <div className="flex flex-col items-start gap-2">
          {rows.length > 0 && (
            <ul ref={list} aria-labelledby={id} className="flex w-full flex-col">
              {rows.map((row, index) => (
                <SnoozeRow
                  key={row.key}
                  row={row}
                  number={index + 1}
                  now={now}
                  change={(next) => {
                    const time = timeOf(next);
                    put(rows.with(index, "error" in time ? next : { ...next, time }));
                  }}
                  remove={() => remove(index)}
                />
              ))}
            </ul>
          )}
          <Button
            ref={add}
            size="small"
            icon={<Plus />}
            disabled={rows.length >= max}
            focusableWhenDisabled
            onClick={() => put([...rows, rowOf(added)])}
          >
            Add a choice
          </Button>
          <p className="text-small text-muted">
            {names.length
              ? `In the menu now: ${names.join(", ")}`
              : `The menu has only ${untilWokenName} and ${chooseTimeName}`}
          </p>
        </div>
      )}
    />
  );
}
