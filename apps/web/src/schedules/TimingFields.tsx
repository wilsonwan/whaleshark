import { Toggle } from "@base-ui/react/toggle";
import { nextTimes, scheduleSchema, weekdays } from "@whaleshark/protocol";
import { Plus, X } from "lucide-react";
import { useState } from "react";
import { IconButton } from "../ui/IconButton";
import { Input } from "../ui/Input";
import { SegmentedControl } from "../ui/SegmentedControl";
import { Select } from "../ui/SearchSelect";
import { FieldError, Line } from "./EditorParts";
import { localZone, type Time } from "./form";
import { dayNames, everyText, nextFull } from "./timing";

type Daily = Extract<Time, { kind: "daily" }>;

const triggerSchema = scheduleSchema.shape.trigger;
const intervals = [15, 30, 60, 120, 180, 240, 360, 480, 720];

function localDate(at: number) {
  if (!Number.isFinite(at) || Number.isNaN(new Date(at).getTime())) return "";
  return new Date(at - new Date(at).getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

/** The next time in words, or nothing while the time is not complete. */
export function nextText(time: Time, now: number, intervalDueAt: number | null = null) {
  if (!triggerSchema.safeParse({ kind: "time", time }).success) return "";
  if (time.kind === "once" && time.at <= now) return "";
  try {
    const next = intervalDueAt ?? nextTimes(time, now, 1)[0];
    return next === undefined ? "" : "Next: " + nextFull(next, now);
  } catch {
    return "";
  }
}

/** An hour after the last of `times`, or the first full hour none of them has. */
export function anotherTime(times: readonly string[]) {
  const [hour = 8, minute = 0] = (times.at(-1) ?? "").split(":").map(Number);
  const text = (hour: number, minute: number) =>
    [hour, minute].map((part) => String(part).padStart(2, "0")).join(":");
  const next = Number.isInteger(hour) && hour < 23 ? text(hour + 1, minute || 0) : undefined;
  if (next && !times.includes(next)) return next;
  return Array.from({ length: 24 }, (_, hour) => text(hour, 0)).find((t) => !times.includes(t));
}

function Days({ time, set }: { time: Daily; set: (time: Time) => void }) {
  return (
    <div role="group" aria-label="Days" className="flex gap-1">
      {weekdays.map((day) => {
        const name = dayNames[day];
        return (
          <Toggle
            key={day}
            aria-label={name}
            title={name}
            pressed={time.days.includes(day)}
            onPressedChange={(pressed) =>
              set({
                ...time,
                days: weekdays.filter((d) => (d === day ? pressed : time.days.includes(d))),
              })
            }
            className="size-7.5 rounded-full bg-control text-small font-medium text-muted transition-colors not-data-pressed:hover:bg-control-hover data-pressed:bg-accent data-pressed:text-accent-fg"
          >
            {name[0]}
          </Toggle>
        );
      })}
    </div>
  );
}

function Times({ time, set }: { time: Daily; set: (time: Time) => void }) {
  const { times } = time;
  const several = times.length > 1;
  const more = anotherTime(times);
  return (
    <div
      role="group"
      aria-label="Times"
      className="flex flex-wrap items-center justify-end gap-1.5"
    >
      {times.map((value, i) => (
        <span key={i} className="flex items-center">
          <Input
            type="time"
            aria-label={several ? `Time ${i + 1}` : "Time"}
            className="w-auto! tabular-nums [&::-webkit-calendar-picker-indicator]:hidden"
            value={value}
            onChange={(e) => {
              const { value } = e.target;
              set({ ...time, times: times.map((old, at) => (at === i ? value : old)) });
            }}
          />
          {several && (
            <IconButton
              label={`Remove ${value || `time ${i + 1}`}`}
              icon={<X />}
              onClick={() => set({ ...time, times: times.filter((_, at) => at !== i) })}
            />
          )}
        </span>
      ))}
      {more && times.length < 24 && (
        <IconButton
          label="Add a time"
          icon={<Plus />}
          onClick={() => set({ ...time, times: [...times, more] })}
        />
      )}
    </div>
  );
}

const zoneText = (zone: string) => "Time zone: " + zone.split("/").at(-1)!.replaceAll("_", " ");

export function Timing({
  time,
  set,
  on,
  intervalDueAt,
  error,
}: {
  time: Time;
  set: (time: Time) => void;
  /** Whether the automation runs by itself. */
  on: boolean;
  intervalDueAt: number | null;
  error?: string | undefined;
}) {
  const [daily, keep] = useState(time.kind === "daily" ? time : undefined);
  const zone = localZone();
  const next = on && nextText(time, Date.now(), intervalDueAt);
  return (
    <>
      <SegmentedControl
        aria-label="When it runs"
        className="self-start"
        options={[
          { value: "daily", label: "On days" },
          { value: "every", label: "Every…" },
          { value: "once", label: "Once" },
        ]}
        value={time.kind}
        onValueChange={(kind) => {
          if (time.kind === "daily") keep(time);
          set(
            kind === "once"
              ? { kind, at: Math.ceil(Date.now() / 60000 + 60) * 60000 }
              : kind === "every"
                ? { kind, minutes: 60 }
                : (daily ?? { kind, zone, days: [...weekdays], times: ["09:00"] }),
          );
        }}
      />
      {time.kind === "once" ? (
        <Line label="Date and time">
          <Input
            type="datetime-local"
            aria-label="Date and time"
            className="w-auto!"
            value={localDate(time.at)}
            onChange={(e) => set({ ...time, at: new Date(e.target.value).getTime() })}
          />
        </Line>
      ) : time.kind === "every" ? (
        <Line label="How often">
          <Select
            aria-label="How often"
            className="w-auto!"
            items={[...new Set([...intervals, time.minutes])]
              .toSorted((a, b) => a - b)
              .map((minutes) => ({ value: String(minutes), label: everyText(minutes) }))}
            value={String(time.minutes)}
            onValueChange={(minutes) => set({ ...time, minutes: Number(minutes) })}
          />
        </Line>
      ) : (
        <>
          <Line label="Days">
            <Days time={time} set={set} />
          </Line>
          <Line label="Time" hint={time.zone !== zone && zoneText(time.zone)}>
            <Times time={time} set={set} />
          </Line>
        </>
      )}
      <FieldError error={error} />
      {next && <p className="text-small text-muted">{next}</p>}
    </>
  );
}
