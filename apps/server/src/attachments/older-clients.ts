import type { EventName, MethodName } from "@whaleshark/protocol";

/** The feature flag of recordings: attachments of the kind `audio`, and `attachments.read`. */
export const audioFeature = "audio-attachments";

/** The replies and events that can hold a message's attachments. */
const carriers: ReadonlySet<string> = new Set<MethodName | EventName>([
  "timeline.fetch",
  "timeline.subscribe",
  "timeline.changed",
  "sessions.queue",
  "sessions.get",
  "attachments.upload",
]);

/** Whether a reply to the method, or an event of the name, can hold a recording. */
export function carriesAttachments(name: string): boolean {
  return carriers.has(name);
}

function isRecording(value: object): value is { kind: "audio" } {
  const fields = value as Record<string, unknown>;
  return fields.kind === "audio" && typeof fields.id === "string" && "mediaType" in fields;
}

/**
 * The value with each recording in it shown as a `file`, for a client that does not know the kind
 * `audio`. Parts that hold none are the same objects as before.
 */
export function withoutRecordings<T>(value: T): T {
  if (typeof value !== "object" || value === null) return value;
  if (Array.isArray(value)) {
    let changed = false;
    const next = value.map((item: unknown) => {
      const shown = withoutRecordings(item);
      if (shown !== item) changed = true;
      return shown;
    });
    return (changed ? next : value) as T;
  }
  if (isRecording(value)) {
    const { durationMs: _length, ...rest } = value as Record<string, unknown>;
    return { ...rest, kind: "file", mediaType: null } as T;
  }
  let changed = false;
  const next: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    const shown = withoutRecordings(item);
    if (shown !== item) changed = true;
    next[key] = shown;
  }
  return (changed ? next : value) as T;
}
