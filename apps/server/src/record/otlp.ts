import { isSeconds, type AttributeName, type CheckedValue } from "./attributes.ts";

export type Checked = Partial<Record<AttributeName, CheckedValue>>;

export interface SpanEntry {
  trace: string;
  span: string;
  parent?: string;
  name: string;
  kind: 1 | 2 | 3;
  /** Milliseconds since 1970, as `end`. */
  start: number;
  end: number;
  failed: boolean;
  attributes: Checked;
}

export interface EventEntry {
  name: string;
  /** Milliseconds since 1970. */
  time: number;
  trace?: string;
  span?: string;
  warns: boolean;
  attributes: Checked;
}

const scope = { name: "whaleshark" };
const statusError = 2;
const severity = { info: 9, warn: 13 } as const;

const nanoseconds = (ms: number) => `${Math.round(ms)}000000`;

function anyValue(name: AttributeName, value: CheckedValue): object {
  if (typeof value === "string") return { stringValue: value };
  if (typeof value === "boolean") return { boolValue: value };
  if (typeof value === "number")
    return isSeconds(name) ? { doubleValue: value } : { intValue: String(value) };
  return { arrayValue: { values: value.map((item) => ({ intValue: String(item) })) } };
}

const keyValues = (attributes: Checked) =>
  Object.entries(attributes).map(([key, value]) => ({
    key,
    value: anyValue(key as AttributeName, value),
  }));

/** One line of a file of spans: an OTLP `TracesData` object as JSON. */
export function tracesLine(resource: Checked, spans: readonly SpanEntry[]): string {
  return `${JSON.stringify({
    resourceSpans: [
      {
        resource: { attributes: keyValues(resource) },
        scopeSpans: [
          {
            scope,
            spans: spans.map((entry) => ({
              traceId: entry.trace,
              spanId: entry.span,
              ...(entry.parent && { parentSpanId: entry.parent }),
              name: entry.name,
              kind: entry.kind,
              startTimeUnixNano: nanoseconds(entry.start),
              endTimeUnixNano: nanoseconds(entry.end),
              attributes: keyValues(entry.attributes),
              ...(entry.failed && { status: { code: statusError } }),
            })),
          },
        ],
      },
    ],
  })}\n`;
}

/** One line of a file of events: an OTLP `LogsData` object as JSON. */
export function eventsLine(resource: Checked, events: readonly EventEntry[]): string {
  return `${JSON.stringify({
    resourceLogs: [
      {
        resource: { attributes: keyValues(resource) },
        scopeLogs: [
          {
            scope,
            logRecords: events.map((entry) => ({
              timeUnixNano: nanoseconds(entry.time),
              observedTimeUnixNano: nanoseconds(entry.time),
              severityNumber: entry.warns ? severity.warn : severity.info,
              eventName: entry.name,
              attributes: keyValues(entry.attributes),
              ...(entry.trace && { traceId: entry.trace }),
              ...(entry.span && { spanId: entry.span }),
            })),
          },
        ],
      },
    ],
  })}\n`;
}
