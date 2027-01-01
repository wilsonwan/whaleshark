import {
  maxNoticeLength,
  legacyAttachmentLimits,
  maxMessageLength,
  mcpAppsFeature,
  missionThreadItemsFeature,
  maxThreadTitleLength,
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

const actWords: Partial<
  Record<string, readonly [one: string, several: (count: number) => string]>
> = {
  started: ["Started a thread", (count) => `Started ${count} threads`],
  sent: ["Wrote to a thread", (count) => `Wrote to ${count} threads`],
  suggested: ["Suggested a thread", (count) => `Suggested ${count} threads`],
  moved: [
    "Moved a session into the project",
    (count) => `Moved ${count} sessions into the project`,
  ],
  left: ["Took a thread out", (count) => `Took ${count} threads out`],
};

/** What can begin Markdown inside a line, or an address that an app would link. */
const markdownMarks =
  /[*`~$@]|\\(?=[!-/:-@[-`{-~]|$)|(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])|<(?=[\p{L}/!?])|&(?=#?\w+;)|:(?=\/\/)|(?<=www)\./giu;

/**
 * The first `length` characters of the title as Markdown that draws them as they are. A space keeps
 * a link apart from its brackets, because `\[` and `\(` begin a formula in the apps.
 */
function plainTitle(title: string, length: number): string {
  const characters = Array.from(title.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " "));
  const shown = characters.length > length ? [...characters.slice(0, length - 1), "…"] : characters;
  return shown.join("").replace(markdownMarks, "\\$&").replaceAll("](", "] (");
}

function threadsAsNotice(fields: Fields): Fields | undefined {
  if (fields.kind !== "threads" || !Array.isArray(fields.threads)) return;
  const { id, seq, rev, time, act } = fields;
  const titles = fields.threads.map(({ title }: { title: string }) => title);
  const [one, several] = (Object.hasOwn(actWords, String(act)) && actWords[String(act)]) || [
    "Thread",
    () => "Threads",
  ];
  const words = titles.length === 1 ? one : several(titles.length);
  const textWith = (length: number) =>
    `${words}: ${titles.map((title) => plainTitle(title, length)).join(", ")}`;
  let length = maxThreadTitleLength;
  while (Array.from(textWith(length)).length > maxNoticeLength) length--;
  return { id, seq, rev, time, kind: "notice", text: textWith(length) };
}

/**
 * The value as a client with these features understands it: each recording is a `file` for one that
 * does not know the kind `audio`, and each proof or line about threads a notice for one that does
 * not know those.
 */
export function forFeatures<T>(value: T, features: readonly string[]): T {
  const ways = [
    ...(features.includes(mcpAppsFeature) ? [] : [withoutApp]),
    ...(features.includes(audioFeature) ? [] : [recordingAsFile]),
    ...(features.includes(proofsFeature) ? [] : [proofAsNotice]),
    ...(features.includes(missionThreadItemsFeature) ? [] : [threadsAsNotice]),
  ];
  if (!features.includes("large-attachments")) value = replaced(value, limitedSelection);
  if (!ways.length) return value;
  return replaced(value, (fields) => {
    for (const way of ways) {
      const shown = way(fields);
      if (shown) return shown;
    }
    return undefined;
  });
}

function limitedSelection(fields: Fields): Fields | undefined {
  const { attachments, text, reused } = fields;
  const { count } = legacyAttachmentLimits;
  if (!Array.isArray(attachments) || attachments.length <= count || typeof text !== "string")
    return;
  const remaining = attachments.length - count;
  const note = `[${remaining} more attachment${remaining === 1 ? "" : "s"}. Update the app to see all files.]`;
  const visible = attachments.slice(0, count) as { id: string }[];
  const shown = new Set(visible.map((file) => file.id));
  return {
    ...fields,
    text: [
      Array.from(text)
        .slice(0, maxMessageLength - note.length - 2)
        .join(""),
      note,
    ]
      .filter(Boolean)
      .join("\n\n"),
    attachments: visible,
    ...(Array.isArray(reused) && { reused: reused.filter((id: string) => shown.has(id)) }),
  };
}
