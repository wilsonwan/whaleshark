import type { Event, Input } from "electron";
import { matches } from "./view-placement";
import { quitKeyChannels } from "./window-channels";
import { fromOwnPage, type PageWindow, type WindowIpc } from "./window-controls";

const choices = ["hold", "twice", "once"] as const;
type QuitChoice = (typeof choices)[number];
export type QuitHint = "hold" | "twice" | "release";

type KeyInput = Parameters<typeof matches>[0] & Pick<Input, "type" | "isAutoRepeat">;

const quitShortcut = { key: "q", code: "KeyQ", ctrl: true, alt: false, shift: false };
const modifiers = ["Control", "Shift", "Alt", "Meta"];

const holdMs = 1200;
const secondPressMs = 500;
const wordsMs = 1500;
const longestWaitMs = 1500;
const shortestWaitMs = 200;

interface Attempt {
  choice: Exclude<QuitChoice, "once">;
  pressedAt: number;
  repeatedAt?: number;
  /** Between two repeats, in milliseconds. */
  longestGap?: number;
  progress: "holding" | "let-go-early" | "held";
}

/**
 * Decides when Ctrl+Q quits. Electron does not say when a key was let go whose press it kept from
 * the page, so only the repeats of a key tell that it is still down.
 */
export class QuitKey {
  #options: { quit: () => void; hint: (hint: QuitHint | null) => void };
  #choice: QuitChoice = "hold";
  #attempt?: Attempt;
  /** The place of the key whose repeats belong to Ctrl+Q, whatever is held with it by then. */
  #down?: string;
  #hint: QuitHint | null = null;
  #timer?: ReturnType<typeof setTimeout>;

  constructor(options: { quit: () => void; hint: (hint: QuitHint | null) => void }) {
    this.#options = options;
  }

  /** Counts from the next press. A value it does not know changes nothing. */
  choose(value: unknown): void {
    this.#choice = choices.find((choice) => choice === value) ?? this.#choice;
  }

  /** Whether the key is Ctrl+Q or what is left of it, which no page and no menu may get. */
  takes(input: KeyInput): boolean {
    if (input.type !== "keyDown") return false;
    const isWhole = matches(input, quitShortcut);
    if (input.isAutoRepeat && (isWhole || input.code === this.#down)) {
      this.#down = input.code;
      this.#repeat(isWhole);
      return true;
    }
    if (modifiers.includes(input.key)) return false;
    this.#down = isWhole ? input.code : undefined;
    if (isWhole) this.#press();
    else this.cancel();
    return isWhole;
  }

  cancel(): void {
    clearTimeout(this.#timer);
    this.#attempt = undefined;
    this.#show(null);
  }

  #press(): void {
    if (this.#choice === "once") return this.#quit();
    const now = performance.now();
    const before = this.#attempt;
    if (before && (before.progress === "held" || now - before.pressedAt <= secondPressMs))
      return this.#quit();
    this.#attempt = { choice: this.#choice, pressedAt: now, progress: "holding" };
    this.#say(this.#choice);
  }

  #repeat(isWhole: boolean): void {
    const attempt = this.#attempt;
    if (!attempt) return;
    const now = performance.now();
    if (attempt.repeatedAt !== undefined)
      attempt.longestGap = Math.max(attempt.longestGap ?? 0, now - attempt.repeatedAt);
    attempt.repeatedAt = now;
    if (attempt.progress === "holding") {
      if (!isWhole) attempt.progress = "let-go-early";
      else if (attempt.choice === "hold" && now - attempt.pressedAt >= holdMs)
        attempt.progress = "held";
    }
    if (attempt.progress === "held") this.#quitOnceLetGo(attempt.longestGap);
    else if (isWhole) this.#say(attempt.choice);
  }

  #say(hint: QuitHint): void {
    this.#show(hint);
    this.#after(wordsMs, () => this.#show(null));
  }

  #quitOnceLetGo(longestGap = longestWaitMs): void {
    this.#show("release");
    const wait = Math.min(Math.max(3 * longestGap, shortestWaitMs), longestWaitMs);
    this.#after(wait, () => this.#quit());
  }

  #after(ms: number, action: () => void): void {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(action, ms);
  }

  #quit(): void {
    this.cancel();
    this.#options.quit();
  }

  #show(hint: QuitHint | null): void {
    if (hint === this.#hint) return;
    this.#hint = hint;
    this.#options.hint(hint);
  }
}

interface KeyedContents {
  on(
    event: "before-input-event",
    listener: (event: Pick<Event, "preventDefault">, input: KeyInput) => void,
  ): unknown;
}

/** Sees every key in every window and page that the app opens from now on. */
export function watchQuitKey(
  app: {
    on(
      event: "web-contents-created",
      listener: (event: unknown, contents: KeyedContents) => void,
    ): unknown;
    on(event: "browser-window-blur", listener: () => void): unknown;
  },
  quitKey: QuitKey,
): void {
  app.on("web-contents-created", (_event, contents) => {
    contents.on("before-input-event", (event, input) => {
      if (quitKey.takes(input)) event.preventDefault();
    });
  });
  app.on("browser-window-blur", () => quitKey.cancel());
}

/** Lets the window's own page say what Ctrl+Q has to do. */
export function installQuitKeyBridge(
  ipc: Pick<WindowIpc, "on">,
  window: PageWindow,
  quitKey: QuitKey,
): void {
  ipc.on(quitKeyChannels.set, (event, choice) => {
    if (!window.isDestroyed() && fromOwnPage(window, event)) quitKey.choose(choice);
  });
}
