import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { eventsFile, pieceNames, tracesFile, type WrittenFile } from "./files.ts";

type Value =
  | { stringValue: string }
  | { boolValue: boolean }
  | { intValue: string }
  | { doubleValue: number }
  | { arrayValue: { values: Value[] } };
type KeyValues = { key: string; value: Value }[];
type Plain = string | number | boolean | Plain[];

interface TracesData {
  resourceSpans: {
    resource: { attributes: KeyValues };
    scopeSpans: {
      spans: {
        traceId: string;
        spanId: string;
        parentSpanId?: string;
        name: string;
        startTimeUnixNano: string;
        endTimeUnixNano: string;
        attributes: KeyValues;
        status?: { code: number };
      }[];
    }[];
  }[];
}

interface LogsData {
  resourceLogs: {
    scopeLogs: {
      logRecords: {
        eventName: string;
        timeUnixNano: string;
        traceId?: string;
        spanId?: string;
        attributes: KeyValues;
      }[];
    }[];
  }[];
}

function plain(value: Value): Plain {
  if ("stringValue" in value) return value.stringValue;
  if ("boolValue" in value) return value.boolValue;
  if ("intValue" in value) return Number(value.intValue);
  if ("doubleValue" in value) return value.doubleValue;
  return value.arrayValue.values.map(plain);
}

const plainAttributes = (attributes: KeyValues): Record<string, Plain> =>
  Object.fromEntries(attributes.map(({ key, value }) => [key, plain(value)]));

function lines<T>(folder: string, file: WrittenFile): T[] {
  const names = readdirSync(folder);
  return pieceNames(file)
    .filter((name) => names.includes(name))
    .reverse()
    .flatMap((name) => readFileSync(join(folder, name), "utf8").split("\n"))
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as T);
}

const milliseconds = (nanoseconds: string) => Number(BigInt(nanoseconds) / 1_000_000n);

export function readSpans(folder: string) {
  return lines<TracesData>(folder, tracesFile).flatMap(({ resourceSpans }) =>
    resourceSpans.flatMap(({ resource, scopeSpans }) =>
      scopeSpans.flatMap(({ spans }) =>
        spans.map((span) => {
          const start = milliseconds(span.startTimeUnixNano);
          const end = milliseconds(span.endTimeUnixNano);
          return {
            trace: span.traceId,
            span: span.spanId,
            parent: span.parentSpanId,
            name: span.name,
            start,
            end,
            seconds: (end - start) / 1000,
            failed: span.status?.code === 2,
            attributes: plainAttributes(span.attributes),
            resource: plainAttributes(resource.attributes),
          };
        }),
      ),
    ),
  );
}

export function readEvents(folder: string) {
  return lines<LogsData>(folder, eventsFile).flatMap(({ resourceLogs }) =>
    resourceLogs.flatMap(({ scopeLogs }) =>
      scopeLogs.flatMap(({ logRecords }) =>
        logRecords.map((entry) => ({
          name: entry.eventName,
          time: milliseconds(entry.timeUnixNano),
          trace: entry.traceId,
          span: entry.spanId,
          attributes: plainAttributes(entry.attributes),
        })),
      ),
    ),
  );
}

/** Everything in the folder, file names included. */
export function recordText(folder: string): string {
  return readdirSync(folder)
    .flatMap((name) => [name, readFileSync(join(folder, name), "utf8")])
    .join("\n");
}
