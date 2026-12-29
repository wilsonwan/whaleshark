import { codexMarks } from "./codex-marks.ts";
import { requestTimeoutMs } from "./codex-models.ts";
import { CodexAnswerError, CodexSilentError, isFields, type CodexRpc } from "./codex-rpc.ts";

export const noSuggestion = "NO_SUGGESTION";

/** How long Codex has to answer a sample before Whaleshark cancels it. */
export const sampleTimeoutMs = 45_000;

export const samplePrompt =
  "Guess the next message the user will send in this conversation. Reply with only that message, " +
  "written as the user would type it, in plain text with no quotes, labels or explanation. If there " +
  `is no good guess, reply with exactly ${noSuggestion}.`;

export const sampleRefusedText = (agent: string) =>
  `Codex ${agent || "of an unknown version"} cannot sample a thread, so it gives no prompt suggestions`;

const refusingAgents = new Set<string>();

export interface CodexSuggestionsSink {
  /** Empty text withdraws the suggestion. */
  report(text: string): void;
  log(line: string): void;
}

interface Sampling {
  turn: string;
  id?: number;
}

/**
 * Asks Codex, after each completed turn of the main thread, for the message the user most likely
 * sends next. At most one sample runs at a time.
 */
export class CodexSuggestions {
  #rpc: CodexRpc;
  #sink: CodexSuggestionsSink;
  #agent = "";
  #sampling: Sampling | undefined;
  #latestTurn: string | undefined;
  #stopped = false;

  constructor(rpc: CodexRpc, sink: CodexSuggestionsSink) {
    this.#rpc = rpc;
    this.#sink = sink;
  }

  /** The user agent Codex named when it was initialised: a refusal is remembered for it. */
  set agent(userAgent: string) {
    this.#agent = userAgent.split(" ")[0] ?? "";
  }

  turnStarting(): void {
    this.#latestTurn = undefined;
    this.cancel();
  }

  turnEnded(thread: string, turn: string | undefined, completed: boolean): void {
    this.#latestTurn = turn;
    this.cancel();
    if (turn === undefined || !completed || this.#stopped || refusingAgents.has(this.#agent))
      return;
    void this.#sample(thread, turn);
  }

  /** Cancels the running sample and asks for no more. */
  stop(): void {
    this.#stopped = true;
    this.cancel();
  }

  cancel(): void {
    const sampling = this.#sampling;
    this.#sampling = undefined;
    if (sampling?.id === undefined) return;
    this.#rpc
      .request("thread/sample/cancel", { requestId: sampling.id }, requestTimeoutMs)
      .catch(() => {});
  }

  async #sample(thread: string, turn: string): Promise<void> {
    const sampling: Sampling = { turn };
    this.#sampling = sampling;
    let result: unknown;
    try {
      result = await this.#rpc.request(
        "thread/sample",
        { threadId: thread, expectedTurnId: turn, prompt: samplePrompt, effort: "low" },
        sampleTimeoutMs,
        undefined,
        (id) => {
          sampling.id = id;
        },
      );
    } catch (error) {
      if (this.#sampling !== sampling) return;
      if (error instanceof CodexSilentError) return this.cancel();
      this.#sampling = undefined;
      if (refusesSampling(error) && !refusingAgents.has(this.#agent)) {
        refusingAgents.add(this.#agent);
        this.#sink.log(sampleRefusedText(this.#agent));
      }
      return;
    }
    if (this.#sampling !== sampling) return;
    this.#sampling = undefined;
    if (this.#latestTurn !== turn || !isFields(result) || result.sourceTurnId !== turn) return;
    const text =
      typeof result.text === "string" && !codexMarks(result.text) ? result.text.trim() : "";
    this.#sink.report(text === noSuggestion ? "" : text);
  }
}

function refusesSampling(error: unknown): boolean {
  return (
    error instanceof CodexAnswerError &&
    (error.code === -32601 ||
      (error.code === -32600 &&
        /unknown variant `thread\/sample`|requires experimentalApi|not supported|unsupported/iu.test(
          error.message,
        )))
  );
}
