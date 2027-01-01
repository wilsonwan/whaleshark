import {
  dictationSampleRate,
  errorCode,
  maxDictationEndMessageLength,
  maxDictationRecordingSamples,
  maxPieceTextLength,
  maxPreviewTentativeLength,
  type EventData,
  type RecognitionOptions,
  defaultRecognitionOptions,
} from "@whaleshark/protocol";
import { MethodError } from "../method-error.ts";
import type { SessionClock } from "../timeline.ts";
import { CleanUp, type CleanUpOptions } from "./clean-up.ts";
import type { vocabulary } from "./correction.ts";
import type { DictationHold } from "./dictation.ts";
import { messageText } from "./message-text.ts";
import type { ModelEntry } from "./models.ts";
import { PcmQueue } from "./pcm-queue.ts";
import { cutText, pieceText, withoutFillers } from "./piece-text.ts";
import { frameSamples, PieceCutter, type Cut, type Piece } from "./pieces.ts";
import { transcriptText } from "./speech-engine.ts";

/** The most audio a dictation holds that is not yet transcribed: 2 minutes. */
export const maxHeldSamples = 2 * 60 * dictationSampleRate;
/** How long a finish has, from the moment it is asked, to end the dictation. */
export const finishLimitMs = 60_000;
export const previewLagSamples = 3 * dictationSampleRate;

export const detectBatchFrames = 31;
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
      transcribed: boolean;
      deadline: number;
      timer: unknown;
    }
  | { name: "ended" };

interface Ready {
  pcm: Int16Array;
  previewed: boolean;
}

interface Preview {
  mode: "idle" | "streaming" | "stopped";
  fedTo: number;
  shown: boolean;
}

type DictationEventName =
  | "dictation.cleaning"
  | "dictation.revised"
  | "dictation.text"
  | "dictation.preview"
  | "dictation.ended";

export interface RecordingOptions {
  voiceReply?: boolean;
  recognition?: Partial<RecognitionOptions>;
  id: string;
  model: string;
  hold: Promise<DictationHold>;
  words?: ReturnType<typeof vocabulary>;
  cleanUp?: CleanUpOptions;
  clock: SessionClock;
  models: readonly ModelEntry[];
  send: <N extends DictationEventName>(name: N, data: EventData<N>) => void;
  /** Called once, synchronously, when the dictation ends and before its `dictation.ended` is sent. */
  onEnd: () => void;
  log: (line: string) => void;
}

/**
 * It ends once, on one of the ways in `Ending`, and then holds no audio and has released its
 * engine hold. Every method is synchronous: the work runs in one loop that makes one engine call
 * at a time.
 */
export class Recording {
  readonly id: string;
  #options: RecordingOptions;
  #phase: Phase = { name: "recording" };
  #nextSeq = 0;
  #received = 0;
  #queue = new PcmQueue();
  #detecting = 0;
  #cutter: PieceCutter;
  readonly #recognition: RecognitionOptions;
  #ready: Ready[] = [];
  #transcribing = 0;
  #nextPiece = 0;
  #cleanUp: CleanUp | undefined;
  #transcript = "";
  #replacement?: string;
  #cleaning = false;
  #preview: Preview = { mode: "idle", fedTo: 0, shown: false };
  #previewOpen = false;
  #hold: DictationHold | undefined;
  #wake: (() => void) | undefined;

  constructor(options: RecordingOptions) {
    this.id = options.id;
    this.#recognition = { ...defaultRecognitionOptions, ...options.recognition };
    this.#cutter = new PieceCutter(this.#recognition.filterSilence);
    if (options.model.startsWith("cloud.")) {
      this.#recognition.language = null;
      this.#recognition.translateToEnglish = false;
    }
    if (options.cleanUp) this.#cleanUp = new CleanUp(options.cleanUp);
    this.#options = options;
    options.hold.then(
      (hold) => this.#acquired(hold),
      (error: unknown) => this.#end({ reason: "failed", message: failureMessage(error) }),
    );
  }

  get accepting(): boolean {
    return this.#phase.name === "recording";
  }

  get heldSamples(): number {
    return (
      this.#queue.length +
      this.#detecting +
      this.#cutter.heldSamples +
      this.#ready.reduce((sum, piece) => sum + piece.pcm.length, 0) +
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

  skipCleanUp() {
    if (this.#cleaning && this.#phase.name === "finishing") {
      this.#replacement = undefined;
      this.#finished(this.#phase.reason);
    }
  }

  cancel(): void {
    this.#end({ reason: "cancelled" });
  }

  #finish(reason: "finished" | "limit"): void {
    if (this.#phase.name !== "recording") return;
    if (this.#received === 0) return this.#end({ reason: "finished" });
    const { clock } = this.#options;
    const deadline = clock.now() + finishLimitMs;
    const timer = clock.setTimeout(() => this.#finishExpired(), finishLimitMs);
    this.#phase = {
      name: "finishing",
      reason,
      flushed: false,
      transcribed: false,
      timer,
      deadline,
    };
    this.#signal();
  }

  #finishExpired(): void {
    if (this.#phase.name !== "finishing") return;
    if (this.#phase.transcribed) this.#finished(this.#phase.reason);
    else
      this.#end({
        reason: "failed",
        message: `The dictation did not finish within ${finishLimitMs / 1000} seconds`,
      });
  }

  #finished(reason: "finished" | "limit") {
    this.#end(
      reason === "limit" ? { reason, message: "Dictation stops after 10 minutes" } : { reason },
    );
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
      if (this.#recognition.liveText && hold.model.liveText) await hold.endPreview();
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

  #task() {
    const { language, translateToEnglish, removeFillers } = this.#recognition;
    return { language, translateToEnglish, removeFillers };
  }

  async #transcribeNext(hold: DictationHold): Promise<boolean> {
    const piece = this.#ready.shift();
    if (piece === undefined) return false;
    this.#transcribing = piece.pcm.length;
    await this.#endPreview(hold);
    if (this.#over()) return true;
    const words = this.#options.words;
    const wordList =
      words && hold.model.wordList && !hold.model.id.startsWith("cloud.") ? words.wordList : [];
    const result = await hold.transcribe(piece.pcm, { wordList, ...this.#task() });
    const raw = transcriptText(result);
    const model = this.#options.models.find((entry) => entry.id === hold.model.id);
    const fixed = model?.hears.length === 1 ? model.hears[0] : undefined;
    const { language, translateToEnglish, removeFillers } = this.#recognition;
    const output =
      typeof result === "string"
        ? translateToEnglish
          ? "en"
          : language || fixed
        : result.language || fixed;
    const filtered = removeFillers ? withoutFillers(raw, output) : raw;
    const text = filtered.trim() ? pieceText(filtered, words?.correct) : "";
    if (this.#over()) return true;
    if (this.#phase.name === "finishing" && this.#options.clock.now() >= this.#phase.deadline) {
      this.#finishExpired();
      return true;
    }
    this.#transcribing = 0;
    if (text !== "") this.#sendText(text);
    else if (piece.previewed) this.#clearPreview();
    return true;
  }

  #sendText(text: string): void {
    const { clock, send } = this.#options;
    const piece = this.#nextPiece++;
    const sent = clock.now();
    send("dictation.text", { dictation: this.id, piece, text });
    if (!this.#cleanUp || this.#over()) return;
    if (this.#options.cleanUp?.final) {
      if (this.#transcript.length <= maxPieceTextLength * 2)
        this.#transcript += (this.#transcript && !/^\p{P}/u.test(text) ? " " : "") + text;
      return;
    }
    this.#cleanUp.submit(
      text,
      sent,
      this.#phase.name === "finishing" ? this.#phase.deadline : Infinity,
      () => clock.now(),
      (revision) => {
        if (this.#over()) return;
        if (revision) send("dictation.revised", { dictation: this.id, piece, text: revision });
        if (this.#phase.name === "finishing" && this.#phase.transcribed) this.#signal();
      },
    );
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
    if (
      !this.#recognition.liveText ||
      !hold.model.liveText ||
      this.#phase.name !== "recording" ||
      preview.mode === "stopped"
    ) {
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
      await hold.startPreview(this.#task());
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
      if (!phase.transcribed && this.#options.cleanUp?.final && this.#cleanUp && this.#transcript) {
        const { clock, send } = this.#options;
        if (
          Array.from(this.#transcript).length > maxPieceTextLength ||
          clock.now() >= phase.deadline
        )
          this.#cleanUp.skip();
        else {
          this.#cleanUp.submit(
            this.#transcript,
            clock.now(),
            phase.deadline,
            () => clock.now(),
            (revision) => {
              if (this.#over()) return;
              this.#replacement = revision;
              this.#signal();
            },
          );
          if (this.#cleanUp.pending) {
            this.#cleaning = true;
            send("dictation.cleaning", { dictation: this.id });
          }
        }
      }
      phase.transcribed = true;
      if (this.#cleanUp?.pending && this.#options.clock.now() < phase.deadline) return false;
      this.#finished(phase.reason);
      return true;
    }
    phase.flushed = true;
    const rest = this.#queue.take(frameSamples);
    this.#queuePiece(this.#cutter.finish(rest, this.#options.voiceReply));
    return true;
  }

  #cut(cut: Cut): void {
    this.#queuePiece(cut.piece);
    this.#preview = { mode: "idle", fedTo: cut.next, shown: false };
  }

  #queuePiece(piece: Piece): void {
    if (piece !== null) {
      this.#ready.push({ pcm: piece, previewed: this.#preview.shown });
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
    const cleanUp = this.#cleanUp?.end(this.#options.log) ?? null;
    this.#queue.clear();
    this.#cutter.dispose();
    this.#ready = [];
    this.#detecting = 0;
    this.#transcribing = 0;
    const hold = this.#hold;
    this.#hold = undefined;
    hold?.release();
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
        ? { dictation: this.id, cleanUp, reason: ending.reason, message: ending.message }
        : { dictation: this.id, cleanUp, reason: ending.reason, message: null };
    if (this.#replacement && (ending.reason === "finished" || ending.reason === "limit"))
      ended.replacement = this.#replacement;
    queueMicrotask(() => send("dictation.ended", ended));
  }

  #tooSlowMessage(): string {
    const models = this.#options.models;
    const used = models.find((model) => model.id === (this.#hold?.model.id ?? this.#options.model));
    if (used === undefined) return "The model is too slow for this connection's computer";
    const smaller = models
      .filter((model) => !model.manualOnly && model.bytes < used.bytes)
      .sort((first, second) => first.bytes - second.bytes)[0];
    return messageText(
      `The model ${used.name} is too slow for this connection's computer${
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
