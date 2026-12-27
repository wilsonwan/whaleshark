import {
  mcpAppsFeature,
  proofsFeature,
  type EventName,
  type MethodName,
} from "@whaleshark/protocol";

/** The feature flag of recordings: attachments of the kind `audio`, and `attachments.read`. */
export const audioFeature = "audio-attachments";

/** The replies and events that can hold a message's attachments or the items of a timeline. */
const carriers: ReadonlySet<string> = new Set<MethodName | EventName>([
  "timeline.fetch",
  "timeline.subscribe",
  "timeline.changed",
  "sessions.queue",
  "sessions.get",
  "attachments.upload",
]);

/** Whether a reply to the method, or an event of the name, can hold what an older client does not know. */
export function carriesNewerKinds(name: string): boolean {
  return carriers.has(name);
}

type Fields = Record<string, unknown>;

/**
 * The value with `replace` done to each object in it, from the outside in, where it gives another
 * one. Parts without such an object are the same objects as before.
 */
function replaced<T>(value: T, replace: (fields: Fields) => Fields | undefined): T {
  if (typeof value !== "object" || value === null) return value;
  if (Array.isArray(value)) {
    let changed = false;
    const next = value.map((item: unknown) => {
      const shown = replaced(item, replace);
      if (shown !== item) changed = true;
      return shown;
    });
    return (changed ? next : value) as T;
  }
  const other = replace(value as Fields);
  if (other) return other as T;
  let changed = false;
  const next: Fields = {};
  for (const [key, item] of Object.entries(value as Fields)) {
    const shown = replaced(item, replace);
    if (shown !== item) changed = true;
    next[key] = shown;
  }
  return (changed ? next : value) as T;
}

function recordingAsFile(fields: Fields): Fields | undefined {
  if (fields.kind !== "audio" || typeof fields.id !== "string" || !("mediaType" in fields)) return;
  const { durationMs: _length, ...rest } = fields;
  return { ...rest, kind: "file", mediaType: null };
}

function withoutApp(fields: Fields): Fields | undefined {
  if (fields.kind !== "other" || typeof fields.app !== "string") return;
  const { app: _app, ...rest } = fields;
  return rest;
}

function proofAsNotice(fields: Fields): Fields | undefined {
  if (fields.kind !== "proof" || typeof fields.proof !== "string") return;
  const { id, seq, rev, time, title, advice } = fields;
  const text = `${String(title)}: ${String(advice)}\n\nUpdate this app to look at it.`;
  return { id, seq, rev, time, kind: "notice", text };
}

/**
 * The value as a client with these features understands it: each recording is a `file` for one that
 * does not know the kind `audio`, and each proof a notice for one that does not know proofs.
 */
export function forFeatures<T>(value: T, features: readonly string[]): T {
  const ways = [
    ...(features.includes(mcpAppsFeature) ? [] : [withoutApp]),
    ...(features.includes(audioFeature) ? [] : [recordingAsFile]),
    ...(features.includes(proofsFeature) ? [] : [proofAsNotice]),
  ];
  if (!ways.length) return value;
  return replaced(value, (fields) => {
    for (const way of ways) {
      const shown = way(fields);
      if (shown) return shown;
    }
    return undefined;
  });
}
