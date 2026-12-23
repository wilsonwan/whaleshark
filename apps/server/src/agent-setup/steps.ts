import headless from "@xterm/headless";
import { maxSetupOptions, maxSetupQuestionLength, type SetupStep } from "@whaleshark/protocol";
import { cutString } from "../item-size.ts";
import type { SessionClock } from "../timeline.ts";

const columns = 100;
const rows = 30;
const settleMs = 150;
const quietMs = 2500;

type Ask = NonNullable<SetupStep["ask"]>;

interface Found {
  ask: Ask;
  /** The line of the question, to tell a question that was answered from one asked again. */
  line: number;
  keys(choice: number): string;
}

const mark = /^[\s│]*(?:[◆?]\s+)?/u;
const cursor = "❯›▶●>";
const option = new RegExp(`^(\\s*(?:│\\s*)?)([${cursor}○]|\\s)\\s+(\\S.*)$`, "u");
const pointed = new RegExp(`^\\s*(?:│\\s*)?[${cursor}]\\s+\\S`, "u");
const yesOrNo = /[([]y(?:es)?\/no?[)\]]\s*[:?]?\s*$/i;
const secret = /key|token|secret|pass(?:word|phrase|code)|\bcode\b|\burl\b/i;
const optional = /\bblank\b|\boptional\b|\bleave empty\b/i;
const working = /\bwaiting\b|…|\.\.\./i;

function question(text: string) {
  const words = text.replace(mark, "").replace(/[\s:>]+$/u, "");
  return cutString(words, maxSetupQuestionLength - 1);
}

/** Says in our words what is known to be asked for. Anything else keeps the agent's words. */
function lineQuestion(text: string) {
  const asked = question(text);
  if (/\b(?:url|address|or)\b/iu.test(asked)) return asked;
  if (/^(?:paste|enter)\b.*\bcode\b/iu.test(asked)) return "Paste the code from the page here";
  if (/^(?:paste|enter) (?:your |the |an )?api key(?: and press enter)?$/iu.test(asked))
    return "Paste your API key here";
  return asked;
}

/** A list with one row pointed at, such as "● Account" over "○ API key". */
function choice(lines: string[]): Found | undefined {
  const at = lines.findLastIndex((line) => pointed.test(line));
  if (at < 0) return;
  const text = lines[at]!.search(/\p{L}|\p{N}/u);
  const entry = (line = "") => {
    const [, , , label] = option.exec(line) ?? [];
    return label && line.search(/\p{L}|\p{N}/u) === text ? label.trim() : undefined;
  };
  let first = at;
  let last = at;
  while (entry(lines[first - 1])) first--;
  while (entry(lines[last + 1])) last++;
  const title = lines[first - 1];
  const options = lines.slice(first, last + 1).map((line) => entry(line)!);
  if (!title?.trim() || options.length < 2 || options.length > maxSetupOptions) return;
  if (/^[\s│]*[◇✓✔]/u.test(title) || lines.slice(last + 1).some((line) => /^\s*[◇◆✓●]/u.test(line)))
    return;
  return {
    ask: {
      kind: "choice",
      question: question(title),
      options: options.map((label) => cutString(label, maxSetupQuestionLength - 1)),
    },
    line: first - 1,
    keys(chosen) {
      const steps = chosen - (at - first);
      return (steps < 0 ? "\x1b[A" : "\x1b[B").repeat(Math.abs(steps)) + "\r";
    },
  };
}

function lineAsk(text: string, line: number): Found {
  return {
    ask: {
      kind: "line",
      question: lineQuestion(text),
      secret: !optional.test(text) && secret.test(text),
      ...(optional.test(text) && { optional: true as const }),
    },
    line,
    keys: () => "\r",
  };
}

function find(lines: string[], cursorLine: number): Found | undefined {
  const last = lines.findLastIndex((line) => line.trim() !== "");
  const text = lines[last];
  if (text === undefined) return;
  if (yesOrNo.test(text))
    return {
      ask: {
        kind: "choice",
        question: question(text.replace(yesOrNo, "")),
        options: ["Yes", "No"],
      },
      line: last,
      keys: (chosen) => (chosen === 0 ? "y\r" : "n\r"),
    };
  const list = choice(lines);
  if (list) return list;
  const framed = lines.findLastIndex((line) => /^\s*◆/u.test(line));
  if (framed >= 0)
    return /^\s*│\s*_?$/u.test(lines[framed + 1] ?? "") && /^\s*└/u.test(lines[framed + 2] ?? "")
      ? lineAsk(lines[framed]!, framed)
      : undefined;
  const typed = cursorLine === last && /[:>?]\s*$/u.test(text);
  const pasted = /:\s*$/u.test(text) && /\b(?:paste|enter|type)\b/i.test(text);
  return typed || pasted ? lineAsk(text, last) : undefined;
}

const address = /https?:\/\/\S+/g;

function findCode(lines: string[]) {
  const text = lines.join("\n").replace(address, " ");
  if (!/\bcode\b/i.test(text)) return;
  const dashed = text.match(/(?<![\w-])[A-Z0-9]{3,8}(?:-[A-Z0-9]{3,8})+(?![\w-])/g);
  return dashed?.at(-1) ?? /\bcode:?\s+([A-Z0-9]{6,12})\b/.exec(text)?.[1];
}

interface Options {
  clock: SessionClock;
  /** Called with each step that differs from the one before it. */
  onStep: (step: SetupStep) => void;
}

/**
 * Reads what a sign-in command shows in its pseudo-terminal, and says what it needs next. It knows
 * the ways of the agents that Whaleshark runs: an address, a one-time code, one line to type, and a
 * list to choose from.
 */
export class SetupSteps {
  #clock: SessionClock;
  #onStep: Options["onStep"];
  #terminal = new headless.Terminal({ cols: columns, rows, allowProposedApi: true });
  #step: SetupStep = { step: 0 };
  #found?: Found;
  #answered?: string;
  #settle?: unknown;
  #quiet?: unknown;
  #ended = false;

  constructor({ clock, onStep }: Options) {
    this.#clock = clock;
    this.#onStep = onStep;
  }

  push(text: string) {
    if (this.#ended) return;
    this.#terminal.write(text);
    this.#settle ??= this.#clock.setTimeout(() => {
      this.#settle = undefined;
      this.#terminal.write("", () => this.#read(false));
    }, settleMs);
    this.#clock.clearTimeout(this.#quiet);
    this.#quiet = this.#clock.setTimeout(() => this.#read(true), quietMs);
  }

  /** What to type for `choice`, or undefined when that question is no longer there. */
  keys(step: number, choice: number) {
    const { ask } = this.#step;
    if (step !== this.#step.step || ask?.kind !== "choice" || choice >= ask.options.length) return;
    return this.#found?.keys(choice);
  }

  /** Hides the question that was just answered until the agent asks something else. */
  answered() {
    if (!this.#found) return;
    this.#answered = this.#key(this.#found);
    this.#found = undefined;
    const { code } = this.#step;
    this.#publish({ ...(code && { code }) });
  }

  end(failed: boolean) {
    if (this.#ended) return;
    this.#ended = true;
    this.#clock.clearTimeout(this.#settle);
    this.#clock.clearTimeout(this.#quiet);
    if (!failed) return this.#terminal.dispose();
    return new Promise<void>((resolve) => {
      this.#terminal.write("", () => {
        const lines = this.#lines().filter((line) => /\p{L}/u.test(line));
        const last = lines.findLast((line) => /^\s*[■✗✘×]/u.test(line)) ?? lines.at(-1);
        const problem = last && question(last.replace(/^[^\p{L}"'“]+/u, ""));
        if (problem) this.#publish({ problem });
        this.#terminal.dispose();
        resolve();
      });
    });
  }

  #lines() {
    const buffer = this.#terminal.buffer.active;
    const lines: string[] = [];
    for (let y = 0; y < buffer.length; y++) {
      const line = buffer.getLine(y);
      const text = line?.translateToString(true) ?? "";
      if (line?.isWrapped && lines.length) lines[lines.length - 1] += text;
      else lines.push(text);
    }
    return lines;
  }

  #cursorLine() {
    const buffer = this.#terminal.buffer.active;
    let line = -1;
    for (let y = 0; y <= buffer.baseY + buffer.cursorY; y++)
      if (y === 0 || !buffer.getLine(y)?.isWrapped) line++;
    return line;
  }

  #key({ ask, line }: Found) {
    return JSON.stringify([line, ask]);
  }

  #read(quiet: boolean) {
    if (this.#ended) return;
    const lines = this.#lines();
    const found = find(lines, this.#cursorLine());
    const code = findCode(lines);
    const waits = found !== undefined && this.#key(found) === this.#answered;
    this.#found = waits ? undefined : found;
    let ask = this.#found?.ask;
    if (!ask && !waits && quiet) {
      const text = lines.join("\n");
      const live = lines.some((line) => /^\s*[◆▲]/u.test(line));
      if (live || (!/https:\/\//.test(text) && !code && !working.test(text)))
        ask = { kind: "unknown" };
    }
    this.#publish({ ...(code && { code }), ...(ask && { ask }) });
  }

  #publish(next: Omit<SetupStep, "step">) {
    const { step, ...current } = this.#step;
    if (JSON.stringify(next) === JSON.stringify(current)) return;
    this.#step = { step: step + 1, ...next };
    this.#onStep(this.#step);
  }
}
