import {
  dictationSampleRate,
  errorCode,
  maxDictationEndMessageLength,
  maxDictationRecordingSamples,
  maxPieceTextLength,
  maxPreviewTentativeLength,
  type EventData,
} from "@whaleshark/protocol";
import { MethodError } from "../method-error.ts";
import type { SessionClock } from "../timeline.ts";
import type { DictationHold } from "./dictation.ts";
import { messageText } from "./message-text.ts";
import type { ModelEntry } from "./models.ts";
import { PcmQueue } from "./pcm-queue.ts";
import { cutText, pieceText } from "./piece-text.ts";
import { frameSamples, PieceCutter, type Cut, type Piece } from "./pieces.ts";

/** The most audio a dictation holds that is not yet transcribed: 2 minutes. */
export const maxHeldSamples = 2 * 60 * dictationSampleRate;
/** How long a finish has, from the moment it is asked, to end the dictation. */
export const finishLimitMs = 60_000;
/** Previews stop for the rest of a piece when they are this far behind the audio received. */
export const previewLagSamples = 3 * dictationSampleRate;

const detectBatchFrames = 31;
const failedMessage = "The dictation failed";

export type Ending =
  | { reason: "finished" }
  | { reason: "cancelled" }
  | { reason: "limit" | "too_slow" | "failed"; message: string };

type Phase =
  | { name: "recording" }
  | {
      name: "finishing";
      reason: "finished" | "limit";
      flushed: boolean;
      timer: unknown;
    }
  | { name: "ended" };

interface Ready {
  pcm: Int16Array;
  previewed: boolean;
}

interface Preview {
  mode: "idle" | "streaming" | "stopped";
  /** The position in the audio that the preview has been fed up to. */
  fedTo: number;
  shown: boolean;
}

type DictationEventName = "dictation.text" | "dictation.preview" | "dictation.ended";

export interface RecordingOptions {
  id: string;
  /** The id of the model the client was told. */
  model: string;
  hold: Promise<DictationHold>;
  clock: SessionClock;
  models: readonly ModelEntry[];
  send: <N extends DictationEventName>(name: N, data: EventData<N>) => void;
  /** Called once, synchronously, when the dictation ends and before its `dictation.ended` is sent. */
  onEnd: () => void;
  log: (line: string) => void;
}

/**
 * One dictation: the audio a client sends, cut at pauses and transcribed piece by piece, with the
 * text sent as events. It ends once, on one of the ways in `Ending`, and then holds no audio and
 * has released its engine hold. Every method is synchronous: the work runs in one loop that makes
 * one engine call at a time.
 */
export class Recording {
  readonly id: string;
  #options: RecordingOptions;
  #phase: Phase = { name: "recording" };
  #nextSeq = 0;
  #received = 0;
  #queue = new PcmQueue();
  #detecting = 0;
  #cutter = new PieceCutter();
  #ready: Ready[] = [];
  #readySamples = 0;
  #transcribing = 0;
  #nextPiece = 0;
  #preview: Preview = { mode: "idle", fedTo: 0, shown: false };
  #previewOpen = false;
  #hold: DictationHold | undefined;
  #wake: (() => void) | undefined;

  constructor(options: RecordingOptions) {
    this.id = options.id;
    this.#options = options;
    options.hold.then(
      (hold) => this.#acquired(hold),
      (error: unknown) => this.#end({ reason: "failed", message: failureMessage(error) }),
    );
  }

  /** Whether the dictation takes audio. */
  get accepting(): boolean {
    return this.#phase.name === "recording";
  }

  /** The samples of audio held and not yet transcribed. */
  get heldSamples(): number {
    return (
      this.#queue.length +
      this.#detecting +
      this.#cutter.heldSamples +
      this.#readySamples +
      this.#transcribing
    );
  }

  /** Holds a chunk. A `seq` that is not the next cancels the dictation and fails. */
  audio(seq: number, pcm: Int16Array): void {
    if (seq !== this.#nextSeq) {
      this.cancel();
      throw new MethodError(
        errorCode.audioOutOfOrder,
        `The chunk has the number ${seq}, and the number ${this.#nextSeq} was expected, so the dictation is cancelled`,
      );
    }
    this.#nextSeq++;
    this.#queue.append(pcm);
    this.#received += pcm.length;
    if (this.heldSamples > maxHeldSamples) {
      this.#end({ reason: "too_slow", message: this.#tooSlowMessage() });
    } else if (this.#received >= maxDictationRecordingSamples) {
      this.#finish("limit");
    } else {
      this.#signal();
    }
  }

  finish(): void {
    this.#finish("finished");
  }

  cancel(): void {
    this.#end({ reason: "cancelled" });
  }

  #finish(reason: "finished" | "limit"): void {
    if (this.#phase.name !== "recording") return;
    if (this.#received === 0) return this.#end({ reason: "finished" });
    const timer = this.#options.clock.setTimeout(
      () =>
        this.#end({
          reason: "failed",
          message: `The dictation did not finish within ${finishLimitMs / 1000} seconds`,
        }),
      finishLimitMs,
    );
    this.#phase = { name: "finishing", reason, flushed: false, timer };
    this.#signal();
  }

  #acquired(hold: DictationHold): void {
    if (this.#over()) {
      hold.release();
      return;
    }
    this.#hold = hold;
    void this.#run(hold);
  }

  async #run(hold: DictationHold): Promise<void> {
    try {
      await hold.resetVoice();
      while (!this.#over()) {
        if (await this.#transcribeNext(hold)) continue;
        if (await this.#detectNext(hold)) continue;
        if (await this.#previewNext(hold)) continue;
        if (this.#finishStep()) continue;
        await new Promise<void>((resolve) => {
          this.#wake = resolve;
        });
      }
    } catch (error) {
      this.#end({ reason: "failed", message: failureMessage(error) });
    }
  }

  async #transcribeNext(hold: DictationHold): Promise<boolean> {
    const piece = this.#ready.shift();
    if (piece === undefined) return false;
    this.#readySamples -= piece.pcm.length;
    this.#transcribing = piece.pcm.length;
    await this.#endPreview(hold);
    if (this.#over()) return true;
    const text = pieceText(await hold.transcribe(piece.pcm, { wordList: [] }));
    if (this.#over()) return true;
    this.#transcribing = 0;
    if (text !== "") {
      this.#options.send("dictation.text", {
        dictation: this.id,
        piece: this.#nextPiece++,
        text,
      });
    } else if (piece.previewed) {
      this.#clearPreview();
    }
    return true;
  }

  async #detectNext(hold: DictationHold): Promise<boolean> {
    const frames = Math.min(Math.floor(this.#queue.length / frameSamples), detectBatchFrames);
    if (frames === 0) return false;
    const pcm = this.#queue.take(frames * frameSamples);
    this.#detecting = pcm.length;
    const probabilities = await hold.detectVoice(pcm);
    if (this.#over()) return true;
    this.#detecting = 0;
    if (probabilities.length !== frames) {
      throw new Error("The speech engine gave the wrong number of voice probabilities");
    }
    for (const cut of this.#cutter.push(pcm, probabilities)) this.#cut(cut);
    return true;
  }

  async #previewNext(hold: DictationHold): Promise<boolean> {
    const preview = this.#preview;
    if (!hold.model.liveText || this.#phase.name !== "recording" || preview.mode === "stopped") {
      return false;
    }
    const to = this.#cutter.end;
    if (to <= preview.fedTo) return false;
    if (this.#received - preview.fedTo > previewLagSamples) {
      preview.mode = "stopped";
      await this.#endPreview(hold);
      return true;
    }
    if (preview.mode === "idle") {
      await this.#endPreview(hold);
      if (this.#over()) return true;
      this.#previewOpen = true;
      await hold.startPreview();
      if (this.#over()) return true;
      preview.mode = "streaming";
    }
    const text = await hold.feedPreview(this.#cutter.slice(preview.fedTo, to));
    if (this.#over()) return true;
    preview.fedTo = to;
    preview.shown = true;
    this.#options.send("dictation.preview", {
      dictation: this.id,
      piece: this.#nextPiece,
      committed: cutText(text.committed, maxPieceTextLength),
      tentative: cutText(text.tentative, maxPreviewTentativeLength),
    });
    return true;
  }

  async #endPreview(hold: DictationHold): Promise<void> {
    if (!this.#previewOpen) return;
    await hold.endPreview();
    this.#previewOpen = false;
  }

  #finishStep(): boolean {
    const phase = this.#phase;
    if (phase.name !== "finishing") return false;
    if (phase.flushed) {
      this.#end(
        phase.reason === "limit"
          ? { reason: "limit", message: "Dictation stops after 10 minutes" }
          : { reason: "finished" },
      );
      return true;
    }
    phase.flushed = true;
    const rest = this.#queue.take(frameSamples);
    this.#add(this.#cutter.finish(rest));
    return true;
  }

  #cut(cut: Cut): void {
    this.#add(cut.piece);
    this.#preview = { mode: "idle", fedTo: cut.next, shown: false };
  }

  #add(piece: Piece): void {
    if (piece !== null) {
      this.#ready.push({ pcm: piece, previewed: this.#preview.shown });
      this.#readySamples += piece.length;
    } else if (this.#preview.shown) {
      this.#clearPreview();
    }
  }

  #clearPreview(): void {
    this.#options.send("dictation.preview", {
      dictation: this.id,
      piece: this.#nextPiece,
      committed: "",
      tentative: "",
    });
  }

  #over(): boolean {
    return this.#phase.name === "ended";
  }

  #signal(): void {
    const wake = this.#wake;
    this.#wake = undefined;
    wake?.();
  }

  #end(ending: Ending): void {
    const phase = this.#phase;
    if (phase.name === "ended") return;
    if (phase.name === "finishing") this.#options.clock.clearTimeout(phase.timer);
    this.#phase = { name: "ended" };
    this.#queue.clear();
    this.#cutter.dispose();
    this.#ready = [];
    this.#readySamples = 0;
    this.#detecting = 0;
    this.#transcribing = 0;
    const hold = this.#hold;
    this.#hold = undefined;
    if (hold !== undefined) {
      if (this.#previewOpen) hold.endPreview().catch(() => {});
      hold.release();
    }
    this.#previewOpen = false;
    this.#signal();
    const { log, onEnd, send } = this.#options;
    log(
      ending.reason === "failed"
        ? `The dictation ${this.id} ended: failed, ${ending.message}`
        : `The dictation ${this.id} ended: ${ending.reason}`,
    );
    onEnd();
    const ended: EventData<"dictation.ended"> =
      "message" in ending
        ? { dictation: this.id, reason: ending.reason, message: ending.message }
        : { dictation: this.id, reason: ending.reason, message: null };
    queueMicrotask(() => send("dictation.ended", ended));
  }

  #tooSlowMessage(): string {
    const models = this.#options.models;
    const used = models.find((model) => model.id === (this.#hold?.model.id ?? this.#options.model));
    if (used === undefined) return "The model is too slow for this machine";
    const smaller = models
      .filter((model) => model.bytes < used.bytes)
      .sort((first, second) => first.bytes - second.bytes)[0];
    return messageText(
      `The model ${used.name} is too slow for this machine${
        smaller === undefined ? "" : `. Choose a smaller model, such as ${smaller.name}`
      }`,
      maxDictationEndMessageLength,
    );
  }
}

function failureMessage(error: unknown): string {
  const text = messageText(
    error instanceof Error ? error.message : String(error),
    maxDictationEndMessageLength,
  );
  return text === "" ? failedMessage : text;
}
