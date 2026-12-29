import { randomBytes } from "node:crypto";
import type { ItemContent, ItemKind, TimelineItem } from "@whaleshark/protocol";
import { prefix } from "../session-title.ts";
import type { Hider } from "./hide.ts";
import { withoutPlaces, withoutStartOfPlace, type Surroundings } from "./places.ts";
import {
  maxCopyBytes,
  maxCopyItems,
  maxItemText,
  maxOrderBytes,
  type CopyItem,
} from "./program/wire.ts";
import { subagentStep, toolStep, type Shown } from "./steps.ts";

/** What is looked at beyond the text a guest is sent, so that a secret across the cut is found. */
const beyondCut = 4096;

export const waitingText = "Waiting for the owner";

type Decision<K extends ItemKind> =
  | "left-out"
  | ((item: Extract<ItemContent, { kind: K }>, around: Surroundings) => Shown | undefined);

/** What a guest sees of each kind of item. Nothing is shown that is not named here. */
export const decisions: { readonly [K in ItemKind]: Decision<K> } = {
  user: ({ from, automatic, text }) =>
    from || automatic || !text.trim() ? undefined : { kind: "person", text, state: "done" },
  agent: ({ text, streaming }) =>
    text.trim() ? { kind: "answer", text, state: streaming ? "live" : "done" } : undefined,
  tool: (item, { folders }) => toolStep(item, folders),
  subagent: subagentStep,
  request: ({ outcome }) =>
    outcome === "open"
      ? { kind: "waiting", text: waitingText, state: "live" }
      : { kind: "step", text: "Waited for the owner", state: "done" },
  "turn-end": ({ outcome }) =>
    outcome === "stopped"
      ? undefined
      : outcome === "failed"
        ? { kind: "step", text: "The agent stopped because something failed", state: "failed" }
        : { kind: "step", text: "The agent was stopped", state: "done" },
  thinking: "left-out",
  notice: "left-out",
  page: "left-out",
  build: "left-out",
  proof: "left-out",
  threads: "left-out",
  "agent-switch": "left-out",
  "session-move": "left-out",
  compaction: "left-out",
};

function decide<K extends ItemKind>(
  item: Extract<ItemContent, { kind: K }>,
  around: Surroundings,
): Shown | undefined {
  const decision: Decision<K> | undefined = Object.hasOwn(decisions, item.kind)
    ? decisions[item.kind as K]
    : undefined;
  return typeof decision === "function" ? decision(item, around) : undefined;
}

const unseen = /[\p{Cc}\p{Bidi_Control}\p{Cs}]/gu;

/** The text without the secrets that can be recognised, places and what nobody sees. */
export function cleaned(
  text: string,
  { grows }: { grows: boolean },
  around: Surroundings,
  hider: Pick<Hider, "hide">,
): string {
  const hidden = hider.hide(text, { grows });
  return withoutPlaces(grows ? withoutStartOfPlace(hidden, around) : hidden, around).replace(
    unseen,
    (character) => (character === "\n" || character === "\t" ? character : ""),
  );
}

/** The item as a guest may read it, or undefined when it is not for guests. */
export function shownItem(
  item: TimelineItem,
  around: Surroundings,
  hider: Pick<Hider, "hide">,
): ShownItem | undefined {
  if (item.kind === "unknown") return undefined;
  const shown = decide(item, around);
  if (!shown) return undefined;
  const read = prefix(shown.text, maxItemText + beyondCut);
  const isPart = read.length < shown.text.length;
  const grows = isPart || (shown.kind === "answer" && shown.state === "live");
  const clean = cleaned(read, { grows }, around, hider);
  const text = prefix(clean, maxItemText);
  const cut = isPart || text.length < clean.length;
  if (!cut && !text.trim()) return undefined;
  return { ...shown, text, ...(cut && { cut }) };
}

export type ShownItem = Omit<CopyItem, "n" | "rev">;

interface Held {
  item: CopyItem;
  bytes: number;
}

export interface CopyChange {
  items: CopyItem[];
  first: number;
}

/** The newest lines of a copy, as many as a guest is sent. */
export class HeldItems {
  readonly #held = new Map<number, Held>();
  #changed = new Map<number, CopyItem>();
  #bytes = 0;
  #rev = 0;
  #first = 1;

  get first(): number {
    return this.#first;
  }

  get all(): CopyChange {
    return { items: [...this.#held.values()].map(({ item }) => item), first: this.#first };
  }

  /** Without `shown`, what is held in this place becomes empty, and nothing begins there. */
  put(n: number, shown: ShownItem | undefined): void {
    if (n < this.#first) return;
    const before = this.#held.get(n);
    if (!shown && !before) return;
    const { kind = "answer", text = "", state = "done", cut } = shown ?? {};
    if (
      before?.item.kind === kind &&
      before.item.text === text &&
      before.item.state === state &&
      before.item.cut === cut
    )
      return;
    const next: CopyItem = { n, rev: ++this.#rev, kind, text, state, ...(cut && { cut }) };
    const bytes = Buffer.byteLength(text) + 64;
    this.#bytes += bytes - (before?.bytes ?? 0);
    this.#held.set(n, { item: next, bytes });
    this.#changed.set(n, next);
  }

  /** Lets go of the oldest lines, and of all before `first`, and gives what changed since the last time. */
  change(first = this.#first): CopyChange {
    const isFull = () => this.#held.size > maxCopyItems || this.#bytes > maxCopyBytes;
    if (first > this.#first || isFull()) {
      this.#first = Math.max(this.#first, first);
      for (const [n, { bytes }] of [...this.#held].sort(([a], [b]) => a - b)) {
        if (n >= this.#first && !isFull()) break;
        this.#held.delete(n);
        this.#bytes -= bytes;
        this.#first = Math.max(this.#first, n + 1);
      }
    }
    const items = [...this.#changed.values()].filter(({ n }) => n >= this.#first);
    this.#changed = new Map();
    return { items, first: this.#first };
  }
}

export const newCopyName = () => randomBytes(9).toString("base64url");

/** What the guests of one link may see of its session, in the order of the session. */
export class GuestCopy {
  /** Another name than any copy before it had. */
  readonly name = newCopyName();
  readonly #around: () => Surroundings;
  readonly #hider: Pick<Hider, "hide">;
  readonly #after: number;
  readonly #places = new Map<string, number>();
  readonly #held = new HeldItems();
  #lastSeq: number;
  #n = 0;

  /** Items that the session got up to `after` are not looked at. */
  constructor(options: { around: () => Surroundings; hider: Pick<Hider, "hide">; after: number }) {
    this.#around = options.around;
    this.#hider = options.hider;
    this.#after = options.after;
    this.#lastSeq = options.after;
  }

  get all(): CopyChange {
    return this.#held.all;
  }

  /** Takes later versions of items, and gives what changed for a guest. */
  take(items: readonly TimelineItem[]): CopyChange {
    const around = this.#around();
    for (const item of [...items].sort((a, b) => a.seq - b.seq)) {
      if (item.seq <= this.#after) continue;
      let n = this.#places.get(item.id);
      if (n === undefined && item.seq <= this.#lastSeq) continue;
      const shown = shownItem(item, around, this.#hider);
      if (n === undefined) {
        n = ++this.#n;
        this.#places.set(item.id, n);
        this.#lastSeq = item.seq;
      }
      this.#held.put(n, shown);
    }
    return this.#held.change();
  }
}

/** The items in pieces of so many bytes, or of one item that takes more. There is always one. */
export function* pieces({ items, first }: CopyChange, most: number): Generator<CopyChange, void> {
  let piece: CopyItem[] = [];
  let bytes = 0;
  for (const item of items) {
    const size = Buffer.byteLength(JSON.stringify(item)) + 1;
    if (piece.length && bytes + size > most) {
      yield { items: piece, first };
      piece = [];
      bytes = 0;
    }
    piece.push(item);
    bytes += size;
  }
  yield { items: piece, first };
}

/** The items in pieces that each fit in one message to the program. */
export const inPieces = (change: CopyChange): CopyChange[] => [
  ...pieces(change, maxOrderBytes / 2),
];
