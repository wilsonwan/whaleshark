import type {
  EngineDevice,
  SpeechTask,
  Transcript,
  EngineSystem,
  LoadedModel,
  ModelPaths,
  PreviewText,
} from "./speech-engine.ts";

/** The longest text, in characters, the child may send. A longer one ends the child. */
export const maxTextLength = 8000;
/** The most bytes, as `v8.serialize` counts them, one message from the child may take. */
export const maxReplyBytes = 1024 * 1024;
/** The longest error message the child may send. The child cuts its messages to it. */
export const maxErrorLength = 500;
export const maxProbabilities = maxReplyBytes / Float32Array.BYTES_PER_ELEMENT;
const maxSystemTextLength = 200;

export type EngineRequestBody =
  | { op: "load"; model: ModelPaths; device: EngineDevice }
  | { op: "detectVoice"; pcm: Int16Array }
  | { op: "loadVoiceDetection"; path: string }
  | { op: "resetVoice" }
  | ({ op: "transcribe"; pcm: Int16Array; wordList: readonly string[] } & SpeechTask)
  | ({ op: "startPreview" } & SpeechTask)
  | { op: "feedPreview"; pcm: Int16Array }
  | { op: "endPreview" }
  | { op: "close" };

/** A request to the child. Every request but `close`, which has no reply, gets one reply. */
export type EngineRequest = EngineRequestBody & { id: number };

export type ReplyOp = Exclude<EngineRequestBody["op"], "close">;

export interface ReplyResults {
  load: LoadedModel;
  detectVoice: Float32Array;
  loadVoiceDetection: undefined;
  resetVoice: undefined;
  transcribe: Transcript;
  startPreview: undefined;
  feedPreview: PreviewText;
  endPreview: undefined;
}

export type ReadyMessage = { type: "ready"; system: EngineSystem };

export type OkReply = {
  [Op in ReplyOp]: { type: "reply"; id: number; ok: true; op: Op; result: ReplyResults[Op] };
}[ReplyOp];

export type FailedReply = { type: "reply"; id: number; ok: false; message: string };

export type ChildMessage = ReadyMessage | OkReply | FailedReply;

export type ParsedMessage = { ok: true; message: ChildMessage } | { ok: false; reason: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isEngineText(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 2 * maxTextLength) return false;
  let characters = 0;
  for (const _ of value) characters++;
  return characters <= maxTextLength;
}

function isText(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length <= max;
}

const replyOps: ReadonlySet<string> = new Set<ReplyOp>([
  "load",
  "detectVoice",
  "loadVoiceDetection",
  "resetVoice",
  "transcribe",
  "startPreview",
  "feedPreview",
  "endPreview",
]);

function parseSystem(value: unknown): EngineSystem | undefined {
  if (!isRecord(value) || !isText(value.library, maxSystemTextLength)) return undefined;
  const gpu = value.gpu;
  if (gpu === null) return { library: value.library, gpu: null };
  if (
    !isRecord(gpu) ||
    !isText(gpu.id, maxSystemTextLength) ||
    !isText(gpu.name, maxSystemTextLength)
  ) {
    return undefined;
  }
  return { library: value.library, gpu: { id: gpu.id, name: gpu.name } };
}

function parseLoaded(value: unknown): LoadedModel | undefined {
  if (!isRecord(value)) return undefined;
  const { device, liveText, wordList } = value;
  if ((device !== "gpu" && device !== "cpu") || typeof liveText !== "boolean") return undefined;
  if (typeof wordList !== "boolean") return undefined;
  const { languageCodes, canTranslateToEnglish } = value;
  if (
    languageCodes !== undefined &&
    (!Array.isArray(languageCodes) ||
      languageCodes.length > 256 ||
      !languageCodes.every((code) => typeof code === "string" && /^[a-z]{2,3}$/.test(code)))
  )
    return undefined;
  if (canTranslateToEnglish !== undefined && typeof canTranslateToEnglish !== "boolean")
    return undefined;
  return {
    device,
    liveText,
    wordList,
    ...(languageCodes && { languageCodes }),
    ...(canTranslateToEnglish !== undefined && { canTranslateToEnglish }),
  };
}

function parsePreview(value: unknown): PreviewText | undefined {
  if (!isRecord(value) || !isEngineText(value.committed)) return undefined;
  if (!isEngineText(value.tentative)) return undefined;
  return { committed: value.committed, tentative: value.tentative };
}

function parseOk(id: number, op: ReplyOp, result: unknown): ParsedMessage {
  const refused = (what: string): ParsedMessage => ({
    ok: false,
    reason: `a ${op} reply with ${what}`,
  });
  switch (op) {
    case "load": {
      const loaded = parseLoaded(result);
      return loaded
        ? { ok: true, message: { type: "reply", id, ok: true, op, result: loaded } }
        : refused("an invalid result");
    }
    case "detectVoice":
      if (!(result instanceof Float32Array) || result.length > maxProbabilities) {
        return refused("an invalid result");
      }
      return { ok: true, message: { type: "reply", id, ok: true, op, result } };
    case "transcribe":
      if (isRecord(result) && isEngineText(result.text) && isText(result.language, 32))
        return {
          ok: true,
          message: {
            type: "reply",
            id,
            ok: true,
            op,
            result: { text: result.text, language: result.language },
          },
        };
      return isEngineText(result)
        ? { ok: true, message: { type: "reply", id, ok: true, op, result } }
        : refused("an invalid or too long text");
    case "feedPreview": {
      const preview = parsePreview(result);
      return preview
        ? { ok: true, message: { type: "reply", id, ok: true, op, result: preview } }
        : refused("an invalid or too long text");
    }
    case "loadVoiceDetection":
    case "resetVoice":
    case "startPreview":
    case "endPreview":
      return result === undefined
        ? { ok: true, message: { type: "reply", id, ok: true, op, result: undefined } }
        : refused("a result");
  }
}

/**
 * Reads one message from the child. Nothing the child sends is used before it passes here: every
 * string and array is bounded, and only the fields the server knows are kept. `reason` names what
 * was wrong, never its value.
 */
export function parseChildMessage(value: unknown): ParsedMessage {
  if (!isRecord(value)) return { ok: false, reason: "a message that is not an object" };
  if (value.type === "ready") {
    const system = parseSystem(value.system);
    return system
      ? { ok: true, message: { type: "ready", system } }
      : { ok: false, reason: "a ready message with an invalid system" };
  }
  if (value.type !== "reply") return { ok: false, reason: "a message of an unknown type" };
  const { id, ok, op } = value;
  if (typeof id !== "number" || !Number.isSafeInteger(id)) {
    return { ok: false, reason: "a reply without an id" };
  }
  if (ok === false) {
    return isText(value.message, maxErrorLength)
      ? { ok: true, message: { type: "reply", id, ok: false, message: value.message } }
      : { ok: false, reason: "a failure reply with an invalid or too long message" };
  }
  if (ok !== true || typeof op !== "string" || !replyOps.has(op)) {
    return { ok: false, reason: "a reply of an unknown kind" };
  }
  return parseOk(id, op as ReplyOp, value.result);
}
