import { markdown } from "./markdown.ts";

interface Item {
  n: number;
  rev: number;
  kind: "person" | "answer" | "step" | "waiting";
  text: string;
  state: "live" | "done" | "failed";
  cut?: true;
}

type Line =
  | {
      kind: "start";
      copy: string;
      rev: number;
      title: string;
      until: number;
      left: number;
      suggest: boolean;
      fresh: boolean;
      older: boolean;
      away: boolean;
      items: Item[];
    }
  | { kind: "items"; rev: number; items: Item[] }
  | { kind: "title"; title: string }
  | { kind: "away"; away: boolean }
  | { kind: "ended" }
  | { kind: "alive" };

export const endedText = "This link has ended.";
export const openedText = "This link was opened in another browser already. Ask for a new one.";
export const partText =
  "This is not the whole link. Open the one that you were sent, or ask for a new one.";
export const invitedText =
  "You were sent a link to watch a session. It works only in the browser that opens it first.";
const lostText = "There is no connection. Trying again…";
const silentMs = 45_000;
const forgetMs = 60_000;
const longestPauseMs = 10_000;
const nearBottom = 48;
const longestTimer = 2 ** 31 - 1;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const post = (path: string, body: object, signal?: AbortSignal) =>
  fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    credentials: "omit",
    cache: "no-store",
    referrerPolicy: "no-referrer",
    signal: signal ?? null,
  });

function newKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace("=", "");
}

const keyStart = "guest-";
/** A link works for a week at most. Kept until the page heard when this one ends. */
const longestMs = 8 * 24 * 3_600_000;

interface Kept {
  key: string;
  /** When the link ends, by the clock of this browser. */
  until: number;
}

function readKept(name: string): Kept | undefined {
  try {
    const kept = JSON.parse(localStorage.getItem(name) ?? "null") as Partial<Kept> | null;
    if (typeof kept?.key !== "string" || typeof kept.until !== "number") return undefined;
    return { key: kept.key, until: kept.until };
  } catch {
    return undefined;
  }
}

/**
 * The key of this browser to one link, which all of its tabs share. A browser that keeps nothing
 * has it until it reloads.
 */
class KeptKey {
  readonly #name: string;

  constructor(id: string) {
    this.#name = `${keyStart}${id}`;
  }

  read(): Kept | undefined {
    return readKept(this.#name);
  }

  write(kept: Kept): void {
    try {
      localStorage.setItem(this.#name, JSON.stringify(kept));
    } catch {
      return;
    }
  }

  /** Lets go of this key. One that another tab put in its place stays. */
  forget(key: string | undefined): void {
    if (key === undefined || this.read()?.key !== key) return;
    localStorage.removeItem(this.#name);
  }

  /** Lets go of the keys of other links that ended while no page of theirs was open. */
  forgetOthers(): void {
    try {
      for (const name of Object.keys(localStorage)) {
        if (!name.startsWith(keyStart) || name === this.#name) continue;
        const kept = readKept(name);
        if (!kept || kept.until <= Date.now()) localStorage.removeItem(name);
      }
    } catch {
      return;
    }
  }
}

function part<T extends HTMLElement>(id: string, type: abstract new () => T): T {
  const element = document.getElementById(id);
  if (!(element instanceof type)) throw new Error(`The page has no ${id}`);
  return element;
}

/** Watches the session of one link, and shows nothing of it any more once the link ended. */
export class Page {
  readonly #title = part("title", HTMLHeadingElement);
  readonly #main = part("main", HTMLElement);
  readonly #older = part("older", HTMLButtonElement);
  readonly #olderLabel = this.#older.textContent;
  readonly #items = part("items", HTMLElement);
  readonly #message = part("message", HTMLElement);
  readonly #down = part("down", HTMLButtonElement);
  readonly #form = part("suggest", HTMLFormElement);
  readonly #text = part("suggestion", HTMLTextAreaElement);
  readonly #answer = part("answer", HTMLElement);
  readonly #quiet = part("quiet", HTMLElement);
  readonly #away = part("away", HTMLElement);
  readonly #until = part("until", HTMLElement);
  readonly #watchButton = part("watch", HTMLButtonElement);
  readonly #id: string;
  readonly #kept: KeptKey;
  #key: string | undefined;
  /** Whether this tab made the key, and no server took it yet. */
  #isNew = false;
  /** Why the secret of the address did not work, while the kept key is still to be tried. */
  #refused: string | undefined;
  readonly #shown = new Map<number, HTMLElement>();
  #secret: string | undefined;
  #copy: string | undefined;
  #rev = 0;
  #ended = false;
  #atBottom = true;
  #forget: ReturnType<typeof setTimeout> | undefined;
  #expiry: ReturnType<typeof setTimeout> | undefined;
  #reading: AbortController | undefined;
  #loadingOlder: AbortController | undefined;

  constructor(fragment: string) {
    const [id = "", secret] = fragment.replace(/^#/, "").split(".");
    this.#id = id;
    this.#secret = secret;
    this.#kept = new KeptKey(id);
    this.#key = this.#kept.read()?.key;
    this.#watchButton.addEventListener("click", () => void this.#accept());
    this.#main.addEventListener("scroll", () => this.#scrolled());
    this.#down.addEventListener("click", () => this.#toBottom());
    this.#older.addEventListener("click", () => void this.#showOlder());
    this.#form.addEventListener("submit", (event) => {
      event.preventDefault();
      void this.#suggest();
    });
    new ResizeObserver(() => {
      if (this.#atBottom) this.#toBottom();
    }).observe(this.#items);
  }

  /**
   * Goes on where this browser opened the link before. Else it waits for a press, since a program
   * that looks at links for somebody may load the page first.
   */
  async begin(): Promise<void> {
    this.#kept.forgetOthers();
    if (this.#kept.read()) return this.#run();
    if (!this.#id || !this.#secret) return this.end(partText);
    this.#say(invitedText);
    this.#watchButton.hidden = false;
  }

  #accept(): Promise<void> {
    this.#watchButton.hidden = true;
    this.#say("Opening…");
    this.#key = this.#kept.read()?.key;
    if (this.#key === undefined) {
      this.#isNew = true;
      this.#key = newKey();
      this.#kept.write({ key: this.#key, until: Date.now() + longestMs });
    }
    return this.#run();
  }

  async #run(): Promise<void> {
    this.#forgetSoon();
    for (let pause = 1000; !this.#ended;) {
      let next = pause;
      try {
        if (this.#secret !== undefined) await this.#open();
        if (!this.#ended) next = (await this.#watch()) ? 1000 : longestPauseMs;
      } catch {
        if (this.#ended) return;
        this.#forgetSoon();
        if (!this.#shown.size) this.#say(this.#lostText);
      }
      if (this.#ended) return;
      await wait(next);
      pause = Math.min(next * 2, longestPauseMs);
    }
  }

  /**
   * Hands the secret in with the key of this browser, and then lets go of the secret. A key that
   * was there before may work although this secret does not.
   */
  async #open(): Promise<void> {
    const reply = await this.#post("open", { secret: this.#secret });
    history.replaceState(null, "", `#${this.#id}`);
    this.#secret = undefined;
    if (!reply.ok) this.#refused = reply.status === 409 ? openedText : endedText;
    if (this.#refused && this.#isNew) this.end(this.#refused);
    this.#isNew = false;
  }

  async #post(path: string, body: object, signal?: AbortSignal): Promise<Response> {
    const reply = await post(path, { id: this.#id, key: this.#key, ...body }, signal);
    if (reply.status >= 500) throw new Error("The page is not served now");
    return reply;
  }

  /** Follows the session until the connection ends. False when the link may not be watched now. */
  async #watch(): Promise<boolean> {
    const reading = new AbortController();
    this.#reading = reading;
    const body = { copy: this.#copy, rev: this.#rev };
    let silent = setTimeout(() => reading.abort(), silentMs);
    try {
      const reply = await this.#post("watch", body, reading.signal);
      if (body.copy !== this.#copy || body.rev !== this.#rev) return true;
      if (reply.status === 429) {
        this.#say("This link is open in three places already. Close one of them to watch here.");
        return false;
      }
      if (!reply.ok || !reply.body) {
        this.end(this.#refused ?? endedText);
        return false;
      }
      this.#refused = undefined;
      clearTimeout(this.#forget);
      this.#forget = undefined;
      const reader = reply.body.pipeThrough(new TextDecoderStream()).getReader();
      let held = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done || this.#ended) break;
        clearTimeout(silent);
        silent = setTimeout(() => reading.abort(), silentMs);
        const lines = (held + value).split("\n");
        held = lines.pop() ?? "";
        for (const line of lines) this.take(JSON.parse(line) as Line);
      }
      return true;
    } finally {
      clearTimeout(silent);
      if (!this.#ended) this.#forgetSoon();
    }
  }

  take(line: Line): void {
    if (this.#ended) return;
    switch (line.kind) {
      case "start":
        this.#copy = line.copy;
        this.#rev = line.rev;
        this.#name(line.title);
        if (line.fresh) this.#resetItems(line.older);
        this.#quiet.hidden = false;
        this.#form.hidden = !line.suggest;
        this.#endAt(line.until, Date.now() + line.left);
        this.#put(line.items);
        this.#away.hidden = !line.away;
        this.#say(this.#shown.size || line.away ? "" : "Nothing was said yet.");
        return;
      case "items":
        this.#rev = line.rev;
        this.#put(line.items);
        if (line.items.length) this.#say("");
        return;
      case "title":
        this.#name(line.title);
        return;
      case "away":
        this.#away.hidden = !line.away;
        return;
      case "ended":
        this.end(endedText);
        return;
      case "alive":
        return;
    }
  }

  /** Takes everything off the page, with the key of this browser, and says why. */
  end(why: string): void {
    this.#ended = true;
    this.#kept.forget(this.#key);
    this.#watchButton.hidden = true;
    this.#clear();
    this.#quiet.hidden = true;
    this.#form.hidden = true;
    this.#text.value = "";
    this.#until.textContent = "";
    this.#say(why);
    clearTimeout(this.#expiry);
    clearTimeout(this.#forget);
  }

  #resetItems(older: boolean): void {
    this.#loadingOlder?.abort();
    this.#older.disabled = false;
    this.#older.textContent = this.#olderLabel;
    this.#older.hidden = !older;
    this.#shown.clear();
    this.#items.replaceChildren();
  }

  #clear(): void {
    this.#reading?.abort();
    this.#resetItems(false);
    this.#away.hidden = true;
    this.#down.hidden = true;
    this.#copy = undefined;
    this.#rev = 0;
    this.#name("");
  }

  #name(title: string): void {
    this.#title.textContent = title;
    document.title = title ? `${title} · Whaleshark` : "Whaleshark";
  }

  #say(text: string): void {
    this.#message.textContent = text;
    this.#message.hidden = !text;
  }

  #forgetSoon(): void {
    this.#forget ??= setTimeout(() => {
      this.#clear();
      this.#say(this.#lostText);
    }, forgetMs);
  }

  /** Only the server knows that a link ended, since the clock of this browser may be wrong. */
  get #lostText(): string {
    const { until = Infinity } = this.#kept.read() ?? {};
    return until <= Date.now() ? endedText : lostText;
  }

  /** `mine` is the same time by the clock of this browser, which may be wrong. */
  #endAt(until: number, mine: number): void {
    clearTimeout(this.#expiry);
    if (this.#key !== undefined) this.#kept.write({ key: this.#key, until: mine });
    const left = mine - Date.now();
    this.#expiry = setTimeout(
      () => (left > longestTimer ? this.#endAt(until, mine) : this.end(endedText)),
      Math.min(Math.max(left, 0), longestTimer),
    );
    const words = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short" });
    this.#until.textContent = `This link works until ${words.format(until)}.`;
  }

  #put(items: readonly Item[]): void {
    for (const item of items) {
      let element = this.#shown.get(item.n);
      if (!element) {
        element = document.createElement("div");
        const after = [...this.#shown].reduce<[number, HTMLElement] | undefined>(
          (best, each) => (each[0] > item.n && (!best || each[0] < best[0]) ? each : best),
          undefined,
        );
        this.#items.insertBefore(element, after?.[1] ?? null);
        this.#shown.set(item.n, element);
      }
      element.className = `${item.kind} ${item.state}`;
      if (item.kind === "answer") markdown(element, item.text);
      else element.textContent = item.text;
      if (item.cut) {
        const note = document.createElement("p");
        note.className = "cut";
        note.textContent = "The rest is too long to show here.";
        element.append(note);
      }
    }
    if (this.#atBottom) this.#toBottom();
  }

  #scrolled(): void {
    const { scrollTop, scrollHeight, clientHeight } = this.#main;
    this.#atBottom = scrollHeight - scrollTop - clientHeight < nearBottom;
    this.#down.hidden = this.#atBottom;
  }

  #toBottom(): void {
    this.#main.scrollTop = this.#main.scrollHeight;
    this.#atBottom = true;
    this.#down.hidden = true;
  }

  async #showOlder(): Promise<void> {
    const before = Math.min(...this.#shown.keys());
    const loading = new AbortController();
    this.#loadingOlder = loading;
    this.#older.disabled = true;
    try {
      const reply = await this.#post("older", { before }, loading.signal);
      if (!reply.ok) return;
      const page = (await reply.json()) as { items: Item[]; older: boolean };
      if (loading.signal.aborted) return;
      const { scrollHeight, scrollTop } = this.#main;
      this.#atBottom = false;
      this.#put(page.items);
      this.#older.textContent = this.#olderLabel;
      this.#older.hidden = !page.older;
      this.#main.scrollTop = scrollTop + this.#main.scrollHeight - scrollHeight;
    } catch {
      if (!loading.signal.aborted) this.#older.textContent = "Try loading earlier messages again";
    } finally {
      if (!loading.signal.aborted) this.#older.disabled = false;
    }
  }

  async #suggest(): Promise<void> {
    const text = this.#text.value.trim();
    if (!text) return;
    try {
      const reply = await this.#post("suggest", { text });
      const { say } = (await reply.json()) as { say: string };
      if (say === "taken") this.#text.value = "";
      this.#answer.textContent =
        say === "taken"
          ? "The owner will see it."
          : say === "waiting"
            ? "Your last suggestion still waits for the owner."
            : "It could not be sent now. Try again later.";
    } catch {
      this.#answer.textContent = "It could not be sent now. Try again later.";
    }
  }
}

export function start(): void {
  addEventListener("pageshow", (event) => {
    if (event.persisted) location.reload();
  });
  addEventListener("hashchange", () => location.reload());
  void new Page(location.hash).begin();
}

if (document.getElementById("items")) start();
