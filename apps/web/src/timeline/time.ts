/*
  The time on a message header. Times are local, on the 24-hour clock.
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

/** The full date and time, such as "Wednesday 12 March 2025, 11:39:05". */
export function fullTime(time: number): string {
  const date = new Date(time);
  const day = `${weekdays[date.getDay()]} ${date.getDate()} ${monthNames[date.getMonth()]} ${date.getFullYear()}`;
  const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  return `${day}, ${clock}`;
}
