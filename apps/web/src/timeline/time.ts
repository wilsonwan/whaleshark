/*
  Times are local, on the 24-hour clock.
*/

const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const monthNames = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
const weekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const pad = (value: number) => String(value).padStart(2, "0");

/** "11:39" today, "12 Mar 11:39" earlier this year, and "12 Mar 2025 11:39" before that. */
export function messageTime(time: number, now: number): string {
  const date = new Date(time);
  const today = new Date(now);
  const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  const sameYear = date.getFullYear() === today.getFullYear();
  if (sameYear && date.getMonth() === today.getMonth() && date.getDate() === today.getDate()) {
    return clock;
  }
  const day = `${date.getDate()} ${months[date.getMonth()]}`;
  return sameYear ? `${day} ${clock}` : `${day} ${date.getFullYear()} ${clock}`;
}

/** "Today, 11:39", "Yesterday, 18:02", "12 March, 09:15", or "12 March 2025, 09:15". */
export function dayTime(time: number, now: number): string {
  const date = new Date(time);
  const today = new Date(now);
  const isDaysAgo = (days: number) =>
    date.toDateString() ===
    new Date(today.getFullYear(), today.getMonth(), today.getDate() - days).toDateString();
  const year = date.getFullYear() === today.getFullYear() ? "" : ` ${date.getFullYear()}`;
  const day = isDaysAgo(0)
    ? "Today"
    : isDaysAgo(1)
      ? "Yesterday"
      : `${date.getDate()} ${monthNames[date.getMonth()]}${year}`;
  return `${day}, ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** The full date and time, such as "Wednesday 12 March 2025, 11:39:05". */
export function fullTime(time: number): string {
  const date = new Date(time);
  const day = `${weekdays[date.getDay()]} ${date.getDate()} ${monthNames[date.getMonth()]} ${date.getFullYear()}`;
  const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  return `${day}, ${clock}`;
}
