import { lined, median, runs } from "./speed-comparison.ts";

/** What a server sent: the bytes, and of how many events when it is more than one result. */
export interface Amount {
  bytes: number;
  events?: number;
}

/** The amounts of one run of the scenario, by what was sent. */
export type Amounts = Readonly<Record<string, Amount>>;

export const bytesOf = (sent: unknown): number => Buffer.byteLength(JSON.stringify(sent));

export function sizeText(bytes: number): string {
  if (bytes < 1000) return `${Math.round(bytes)} bytes`;
  if (bytes < 999_950) return `${(bytes / 1000).toFixed(1)} kB`;
  return `${(bytes / 1e6).toFixed(2)} MB`;
}

function usual(all: readonly Amounts[], name: string): string {
  const amounts = all.map((one) => one[name]!);
  const size = sizeText(median(amounts.map(({ bytes }) => bytes)));
  const events = amounts.flatMap(({ events }) => events ?? []);
  return events.length > 0 ? `${Math.round(median(events))} events, ${size}` : size;
}

/** One column for each version, whose name is above it. */
export function amountsText(versions: Readonly<Record<string, readonly Amounts[]>>): string {
  const all = Object.values(versions);
  const names = Object.keys(all[0]?.[0] ?? {}).filter((name) =>
    all.every((amounts) => amounts.every((one) => name in one)),
  );
  return [
    ...lined([
      ["sent by the server", ...Object.keys(versions)],
      ...names.map((name) => [name, ...all.map((amounts) => usual(amounts, name))]),
    ]),
    "",
    `The middle of ${runs(all[0]?.length ?? 0)}${all.length > 1 ? " of each version" : ""}. The sizes are those of the JSON.`,
  ].join("\n");
}
