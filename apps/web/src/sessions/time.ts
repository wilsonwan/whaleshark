/*
  Times are local, and clock times use the 24-hour clock.
*/

export const dateTimeText = (time: number) => new Date(time).toLocaleString("en-GB");

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;

const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const pad = (value: number) => String(value).padStart(2, "0");

/** "now", "5m", "3h", "2d", and from 7 days a date such as "12 Mar". */
export function sinceText(time: number, now: number): string {
  const elapsed = Math.max(0, now - time);
  if (elapsed < minute) return "now";
  if (elapsed < hour) return `${Math.floor(elapsed / minute)}m`;
  if (elapsed < day) return `${Math.floor(elapsed / hour)}h`;
  if (elapsed < 7 * day) return `${Math.floor(elapsed / day)}d`;
  return dateText(new Date(time), now);
}

function dateText(date: Date, now: number) {
  const text = `${date.getDate()} ${months[date.getMonth()]}`;
  return date.getFullYear() === new Date(now).getFullYear()
    ? text
    : `${text} ${date.getFullYear()}`;
}

function sameDay(a: Date, b: Date) {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

const clockText = (date: Date) => `${pad(date.getHours())}:${pad(date.getMinutes())}`;

/** "just now", "5m ago", "3h ago", "2d ago", and from 7 days a date such as "12 Mar". */
export function agoText(time: number, now: number): string {
  const since = sinceText(time, now);
  if (since === "now") return "just now";
  return now - time < 7 * day ? `${since} ago` : since;
}

/** "today", "yesterday", "3 days ago", "last week", and from 14 days a date such as "12 Mar". */
export function dayText(time: number, now: number): string {
  const days = Math.round((midnight(now) - midnight(time)) / day);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 7) return `${days} days ago`;
  return days < 14 ? "last week" : dateText(new Date(time), now);
}

const midnight = (time: number) => new Date(time).setHours(0, 0, 0, 0);

/**
  "today 18:00", "tomorrow 09:00", a weekday such as "Mon 09:00" up to 6 days ahead, and then a date
  such as "12 Mar 09:00". A time that has passed reads as `agoText` gives it.
*/
export function aheadText(time: number, now: number): string {
  if (time < now) return agoText(time, now);
  const date = new Date(time);
  const ahead = new Date(now);
  const clock = clockText(date);
  for (let days = 0; days < 7; days++) {
    if (sameDay(date, ahead)) {
      const name = ["today", "tomorrow"][days] ?? weekdays[date.getDay()];
      return `${name} ${clock}`;
    }
    ahead.setDate(ahead.getDate() + 1);
  }
  return `${dateText(date, now)} ${clock}`;
}

/** "until 18:00" today, otherwise "until Mon 09:00". */
export function untilText(time: number, now: number): string {
  const date = new Date(time);
  const clock = clockText(date);
  return sameDay(date, new Date(now))
    ? `until ${clock}`
    : `until ${weekdays[date.getDay()]} ${clock}`;
}

/** "14:20" today, otherwise "12 Mar 14:20". */
export function momentText(time: number, now: number): string {
  const date = new Date(time);
  const clock = clockText(date);
  return sameDay(date, new Date(now)) ? clock : `${dateText(date, now)} ${clock}`;
}

/** 09:00 on the next calendar day. */
export function tomorrowAtNine(now: number): number {
  const date = new Date(now);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1, 9).getTime();
}

/** 09:00 on the next Monday after today. On a Monday, next week's. */
export function mondayAtNine(now: number): number {
  const date = new Date(now);
  const ahead = (1 - date.getDay() + 7) % 7 || 7;
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + ahead, 9).getTime();
}
