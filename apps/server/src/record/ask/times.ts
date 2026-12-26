import type { RecordedEvent, Recording } from "./recording.ts";

const units = { m: 60_000, h: 3_600_000, d: 86_400_000 } as const;
const duration = /^(\d{1,4})([mhd])$/;
const versionShape = /^v?\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?$/;
const isoShape =
  /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

export const timeHelp =
  "a length back from now (90m, 24h, 7d), a time (2026-12-23T08:00:00Z), a version of the server (0.0.2), or update for the last change of version";

/** The milliseconds of a length such as `24h`, or undefined. */
export function durationMs(text: string): number | undefined {
  const match = duration.exec(text);
  return match ? Number(match[1]) * units[match[2] as keyof typeof units] : undefined;
}

function firstStarts(recording: Recording): { version: string; time: number }[] {
  const first = new Map<string, number>();
  const told = [
    ...recording.spans.map(({ version, start }) => ({ version, time: start })),
    ...recording.events.map(({ version, time }) => ({ version, time })),
  ];
  for (const { version, time } of told)
    if (version !== undefined) first.set(version, Math.min(time, first.get(version) ?? time));
  return [...first].map(([version, time]) => ({ version, time })).sort((a, b) => a.time - b.time);
}

function lastUpdate(recording: Recording): number | undefined {
  let start: RecordedEvent | undefined;
  for (let index = recording.events.length - 1; index >= 0; index--) {
    const event = recording.events[index]!;
    if (event.name !== "server_run.started" || event.version === undefined) continue;
    if (start && start.version !== event.version) return start.time;
    start = event;
  }
  if (!start) return firstStarts(recording).at(-1)?.time;
  const { version, time } = start;
  const first = recording.events.find((event) => event.version === version);
  const span = recording.spans.find(
    (entry) => entry.version === version && !entry.operation.startsWith("app_"),
  );
  return Math.min(first?.time ?? time, span?.start ?? time);
}

/** The time that a person or a script named, in milliseconds since 1970, or what is wrong with it. */
export function timeOf(
  text: string,
  now: number,
  recording: Recording,
): number | { error: string } {
  const back = durationMs(text);
  if (back !== undefined) return now - back;
  if (text === "update")
    return lastUpdate(recording) ?? { error: "The record does not say which version ran." };
  if (isoShape.test(text)) {
    const time = Date.parse(text);
    if (!Number.isNaN(time)) return time;
  }
  if (versionShape.test(text)) {
    const starts = firstStarts(recording);
    const wanted = text.replace(/^v/, "");
    const found = starts.find(({ version }) => version.replace(/^v/, "") === wanted);
    if (found) return found.time;
    const known = starts.map(({ version }) => version).join(", ") || "none";
    return { error: `The record does not tell of the version ${text}. It tells of: ${known}.` };
  }
  return { error: `Not a time: use ${timeHelp}.` };
}
