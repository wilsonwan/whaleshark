import {
  took,
  turnParts,
  type DiagnosticsReport,
  type Finding,
  type PartTimes,
  type ReportRange,
} from "@whaleshark/protocol";
import { dayText } from "../sessions";
import { partNames } from "./parts";

export const rangeNames: Record<ReportRange, string> = {
  day: "24 hours",
  week: "7 days",
  update: "Since the update",
};

const clock = (time: number) =>
  new Date(time).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
const weekday = (time: number, style: "long" | "short") =>
  new Date(time).toLocaleDateString("en-GB", { weekday: style });

/** "today", "yesterday", "Tuesday" within the last 6 days, and then a date such as "12 Mar". */
function dayWord(time: number, now: number): string {
  const day = dayText(time, now);
  if (day.endsWith(" days ago")) return weekday(time, "long");
  return day === "last week"
    ? new Date(time).toLocaleDateString("en-GB", { day: "numeric", month: "short" })
    : day;
}

function onDay(time: number, now: number): string {
  const day = dayWord(time, now);
  return day === "today" || day === "yesterday" ? day : `on ${day}`;
}

/** "14:02" today, otherwise "yesterday at 14:02" or "on Tuesday at 14:02". */
const moment = (time: number, now: number) =>
  dayWord(time, now) === "today" ? `at ${clock(time)}` : `${onDay(time, now)} at ${clock(time)}`;

/** Such as "Tue 16:20". */
export const shortMoment = (time: number) => `${weekday(time, "short")} ${clock(time)}`;

const times = (count: number) => (count === 1 ? "Once" : `${count} times`);

type ReportFacts = Pick<DiagnosticsReport, "compared" | "from">;

function failedLine(finding: Extract<Finding, { kind: "failed" }>, compared: boolean, now: number) {
  const { why, count, before, first, last } = finding;
  const ended = `last ${moment(last, now)}`;
  if (compared && why === "new")
    return count === 1 ? `New, ${moment(last, now)}` : `New since ${dayWord(first, now)}, ${ended}`;
  if (compared && why === "more")
    return `${before === 0 ? "Never" : times(before)} in the 7 days before, ${ended}`;
  return count === 1
    ? moment(last, now).replace(/^./, (letter) => letter.toUpperCase())
    : `First ${moment(first, now)}, ${ended}`;
}

function slowerLine(
  finding: Extract<Finding, { kind: "slower" }>,
  range: ReportRange,
  from: number,
  now: number,
) {
  const is = took(finding.now);
  const was = took(finding.before);
  const sinceUpdate = range === "update" && (finding.since ?? from) === from;
  const earlier = sinceUpdate ? `before the update ${onDay(from, now)}` : "in the 7 days before";
  if (finding.part === "slow_end") return `1 in 20 takes longer than ${is}, was ${was} ${earlier}`;
  return finding.since !== undefined && finding.since > from
    ? `Usually ${is} since ${dayWord(finding.since, now)}, was ${was}`
    : `Usually ${is}, was ${was} ${earlier}`;
}

/** The second line of a finding. */
export function findingLine(
  finding: Finding,
  range: ReportRange,
  { compared, from }: ReportFacts,
  now: number,
): string {
  if (finding.kind === "slower") return slowerLine(finding, range, from, now);
  const line = failedLine(finding, compared, now);
  return finding.cause ? `${line}. ${finding.cause}` : line;
}

/** Such as "Tests 4 min 10 s, Waited for you 21 min". */
export const partsText = (parts: PartTimes) =>
  turnParts
    .flatMap((part) => (parts[part] ? [`${partNames[part]} ${took(parts[part])}`] : []))
    .join(", ") || "Nothing";

/** The name of a column, short under it and whole where one is told on its own. */
export function columnName(start: number, hours: boolean, whole = false): string {
  if (hours) return whole ? `${weekday(start, "short")} ${clock(start)}` : clock(start);
  return new Date(start).toLocaleDateString(
    "en-GB",
    whole ? { weekday: "long", day: "numeric", month: "short" } : { weekday: "short" },
  );
}

export const dateName = (start: number) =>
  new Date(start).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
