/** What this device keeps of a card in the chat of a project. It holds no words of it. */
export interface KeptCard {
  /** Only a question leaves a card once it is answered. */
  kind: "question" | "request" | "ask";
  /** The session that asks. Null for an ask of the coordinator. */
  session: string | null;
  id: string;
  seq: number;
  /** When it came up, in milliseconds since the epoch. */
  at: number;
  thread: string | null;
  /** Whether the person put it away. */
  isAway: boolean;
  /**
   * The `seq` of the item in the chat that gave the question its place, which is news or a message
   * of the coordinator, or 0 where it came up. Missing until its place was on the page.
   */
  told?: number | undefined;
}

export const keptCardsKey = "whaleshark.chat-cards";
/** The most cards that are kept for one chat, and the most chats. Those changed longest ago go first. */
export const keptCardsPerChat = 50;
export const keptChats = 200;

type Stored = Record<string, unknown>;

/** What storage did not take, for as long as the window is open. */
let unsaved: Stored | null = null;

const isObject = (value: unknown): value is Stored =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isPlace = (value: unknown) => typeof value === "number" && Number.isFinite(value);
const isIdOrNull = (value: unknown) => value === null || typeof value === "string";

const isCard = (value: unknown): value is KeptCard =>
  isObject(value) &&
  (value.kind === "question" || value.kind === "request" || value.kind === "ask") &&
  typeof value.id === "string" &&
  isIdOrNull(value.session) &&
  isIdOrNull(value.thread) &&
  isPlace(value.seq) &&
  isPlace(value.at) &&
  typeof value.isAway === "boolean" &&
  (value.told === undefined || isPlace(value.told));

function stored(): Stored {
  if (unsaved) return unsaved;
  try {
    const value: unknown = JSON.parse(localStorage.getItem(keptCardsKey) ?? "null");
    return isObject(value) ? value : {};
  } catch {
    return {};
  }
}

function cardsIn(all: Stored, chat: string): readonly KeptCard[] {
  const cards = Object.hasOwn(all, chat) ? all[chat] : undefined;
  return Array.isArray(cards) ? cards.filter(isCard) : [];
}

/** The cards of a chat, by its computer and session. Those changed last come last. */
export const keptCards = (chat: string) => cardsIn(stored(), chat);

const isSame = (a: KeptCard, b: Pick<KeptCard, "session" | "id">) =>
  a.id === b.id && a.session === b.session;

/** Keeps some cards of a chat as they are now, and drops others. */
export function changeKeptCards(
  chat: string,
  { keep = [], drop = [] }: { keep?: readonly KeptCard[]; drop?: readonly KeptCard[] },
) {
  if (!keep.length && !drop.length) return;
  const all = stored();
  const others = cardsIn(all, chat).filter(
    (card) => ![...keep, ...drop].some((changed) => isSame(card, changed)),
  );
  const cards = [...others, ...keep].slice(-keptCardsPerChat);
  const { [chat]: _, ...chats } = all;
  const entries = [...Object.entries(chats), ...(cards.length ? [[chat, cards] as const] : [])];
  const next = Object.fromEntries(entries.slice(-keptChats));
  try {
    localStorage.setItem(keptCardsKey, JSON.stringify(next));
    unsaved = null;
  } catch {
    unsaved = next;
  }
}

/** For tests: forgets what storage did not take. */
export function resetKeptCards() {
  unsaved = null;
}
