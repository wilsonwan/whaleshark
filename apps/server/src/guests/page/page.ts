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
const lostText = "There is no connection. Trying again…";
const silentMs = 45_000;
const forgetMs = 60_000;
const longestPauseMs = 10_000;
const busyPauseMs = 60_000;
const nearBottom = 48;
const longestTimer = 2 ** 31 - 1;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const post = (path: string, body: object, signal?: AbortSignal) =>
  fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    credentials: "same-origin",
    cache: "no-store",
    referrerPolicy: "no-referrer",
    signal: signal ?? null,
  });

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
  readonly #items = part("items", HTMLElement);
  readonly #message = part("message", HTMLElement);
  readonly #down = part("down", HTMLButtonElement);
  readonly #form = part("suggest", HTMLFormElement);
  readonly #text = part("suggestion", HTMLTextAreaElement);
  readonly #answer = part("answer", HTMLElement);
  readonly #quiet = part("quiet", HTMLElement);
  readonly #away = part("away", HTMLElement);
  readonly #until = part("until", HTMLElement);
  readonly #id: string;
  readonly #shown = new Map<number, HTMLElement>();
  #secret: string | undefined;
  #copy: string | undefined;
  #rev = 0;
  #ended = false;
  #atBottom = true;
  #forget: ReturnType<typeof setTimeout> | undefined;
  #expiry: ReturnType<typeof setTimeout> | undefined;
  #reading: AbortController | undefined;

  constructor(fragment: string) {
    const [id = "", secret] = fragment.replace(/^#/, "").split(".");
    this.#id = id;
    this.#secret = secret;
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

  async run(): Promise<void> {
    if (!this.#id) return this.end(endedText);
    this.#forgetSoon();
    for (let pause = 1000; !this.#ended;) {
      let next = pause;
      try {
        const open = this.#secret === undefined || (await this.#open());
        if (open) {
          const began = await this.#watch();
          if (began) next = 1000;
          else next = longestPauseMs;
        } else next = busyPauseMs;
      } catch {
        this.#forgetSoon();
      }
      if (this.#ended) return;
      await wait(next);
      pause = Math.min(next * 2, longestPauseMs);
    }
  }

  /** Whether this browser may watch now. It is false when there were too many wrong tries. */
  async #open(): Promise<boolean> {
    const reply = await post("open", { id: this.#id, secret: this.#secret });
    if (reply.status === 429) {
      this.#say("Too many tries. Trying again in a minute…");
      return false;
    }
    if (reply.status === 409) this.end(openedText);
    else if (!reply.ok) this.end(endedText);
    else this.#secret = undefined;
    return reply.ok;
  }

  /** Follows the session until the connection ends. False when the link may not be watched now. */
  async #watch(): Promise<boolean> {
    const reading = new AbortController();
    this.#reading = reading;
    const body = { id: this.#id, copy: this.#copy, rev: this.#rev };
    let silent = setTimeout(() => reading.abort(), silentMs);
    try {
      const reply = await post("watch", body, reading.signal);
      if (reply.status === 429) {
        this.#say("This link is open in three places already. Close one of them to watch here.");
        return false;
      }
      if (!reply.ok || !reply.body) {
        this.end(endedText);
        return false;
      }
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
        if (line.fresh) {
          this.#shown.clear();
          this.#items.replaceChildren();
          this.#older.hidden = !line.older;
        }
        this.#quiet.hidden = false;
        this.#form.hidden = !line.suggest;
        this.#endAt(line.until);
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

  /** Takes everything off the page and says why. */
  end(why: string): void {
    this.#ended = true;
    this.#clear();
    this.#quiet.hidden = true;
    this.#form.hidden = true;
    this.#text.value = "";
    this.#until.textContent = "";
    this.#say(why);
    clearTimeout(this.#expiry);
    clearTimeout(this.#forget);
    this.#reading?.abort();
  }

  #clear(): void {
    this.#shown.clear();
    this.#items.replaceChildren();
    this.#away.hidden = true;
    this.#older.hidden = true;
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
      this.#say(lostText);
    }, forgetMs);
  }

  #endAt(until: number): void {
    clearTimeout(this.#expiry);
    const left = until - Date.now();
    this.#expiry = setTimeout(
      () => (left > longestTimer ? this.#endAt(until) : this.end(endedText)),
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
    const copy = this.#copy;
    this.#older.disabled = true;
    try {
      const reply = await post("older", { id: this.#id, before });
      if (!reply.ok) return;
      const page = (await reply.json()) as { items: Item[]; older: boolean };
      if (this.#ended || copy !== this.#copy) return;
      const { scrollHeight, scrollTop } = this.#main;
      this.#atBottom = false;
      this.#put(page.items);
      this.#older.hidden = !page.older;
      this.#main.scrollTop = scrollTop + this.#main.scrollHeight - scrollHeight;
    } catch {
      this.#say(lostText);
    } finally {
      this.#older.disabled = false;
    }
  }

  async #suggest(): Promise<void> {
    const text = this.#text.value.trim();
    if (!text) return;
    try {
      const reply = await post("suggest", { id: this.#id, text });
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

/** Starts the page, and takes the secret out of the address at once. */
export function start(): void {
  const { hash } = location;
  const page = new Page(hash);
  history.replaceState(null, "", hash.split(".")[0] || location.pathname);
  addEventListener("pageshow", (event) => {
    if (event.persisted) location.reload();
  });
  addEventListener("hashchange", () => location.reload());
  void page.run();
}

if (document.getElementById("items")) start();
