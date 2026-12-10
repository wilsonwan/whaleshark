/*
  The times on session rows, and the times the Snooze items pick. Times are local, and clock
  times use the 24-hour clock.
*/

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
  const date = new Date(time);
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

/** "until 18:00" today, otherwise "until Mon 09:00". */
export function untilText(time: number, now: number): string {
  const date = new Date(time);
  const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  return sameDay(date, new Date(now))
    ? `until ${clock}`
    : `until ${weekdays[date.getDay()]} ${clock}`;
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
