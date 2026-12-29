import type { DatabaseSync } from "node:sqlite";
import {
  errorCode,
  maxNoticeLength,
  withThreadTitles,
  type RequestDetails,
} from "@whaleshark/protocol";
import { cutString } from "../item-size.ts";
import { ActionError, ListingError, SessionLimitError, type Sessions } from "../sessions.ts";
import { MessageStore } from "./message-store.ts";
import { isPaused } from "./pause.ts";
import type { MissionStore, News, StoredMission } from "./store.ts";
import { maxReportLength } from "./words.ts";

/** The most messages of agents that wait for one coordinator. */
export const maxUnreadMessages = 20;

/** The most messages between two projects without the person. */
const maxAlone = 8;

/** The most projects that a refusal names. */
const maxListed = 20;

const maxCardName = 100;

export const unreadMessages = (news: readonly News[]) =>
  news.filter(({ kind, session }) => kind === "told" && session !== null).length;

export const takesMessages = ({ projectMessages = true }: StoredMission) => projectMessages;

type Approval = Extract<RequestDetails, { kind: "approval" }>;

interface Options {
  db: DatabaseSync;
  store: MissionStore;
  sessions: Pick<Sessions, "addNotices" | "hideGiven" | "conversation">;
  now: () => number;
  coordinated: (session: string) => StoredMission;
  /** The session of the coordinator of a project. */
  coordinator: (mission: string) => string | undefined;
  isOpen: (mission: StoredMission) => boolean;
  /** Runs after a project got a message. */
  told: (mission: string) => void;
}

export interface Message {
  /** The name of the other project as the person said it, or its id. */
  project: string;
  text: string;
}

/** What a message is sent with, once nothing stands against it. */
interface Ready {
  target: StoredMission;
  /** The session of its coordinator. */
  session: string;
  notices: { from: string; sent: string };
  wrote: ReturnType<MessageStore["wrote"]>;
}

const refused = (text: string) => new ActionError(errorCode.notAllowed, text);

const plainName = (name: string) => name.trim().replace(/\s+/gu, " ").toLowerCase();

/** In a code block that nothing in the words can end, so that they are shown as they are. */
function noticeOf(before: string, name: string, words: string): string {
  const runs = words.match(/`+/gu) ?? [];
  const marks = "`".repeat(Math.max(2, ...runs.map((run) => run.length)) + 1);
  return `${before} “${name}”:\n\n${marks}\n${words}\n${marks}`;
}

function cardOf({ id, title }: StoredMission, words: string): Approval {
  const name = cutString(title, maxCardName);
  return {
    kind: "approval",
    title: `Allow messages between this project and “${name}”?`,
    reason: "What is shared stays in both projects, even if you archive one of them.",
    subject: { kind: "tool", name: `Message to “${name}”`, input: words },
    choices: [
      { id: "once", label: "Allow once", allows: true },
      { id: "always", label: "Always allow", allows: true },
      { id: "deny", label: "Deny", allows: false },
    ],
    message: { mission: id, title: name },
  };
}

/** What the coordinators of two projects write to each other, each time with a yes of the person. */
export class Messages {
  readonly #options: Options;
  readonly #pairs: MessageStore;

  constructor(options: Options) {
    this.#options = options;
    this.#pairs = new MessageStore(options.db);
  }

  /** Forgets every pair of a project. For the transaction that turns its messages off. */
  forget(mission: string): void {
    this.#pairs.forget(mission);
  }

  /** `ask` shows a card to the person, and gives the id of their choice and whether it allows. */
  async send(
    caller: string,
    { project, text }: Message,
    ask: (card: Approval) => Promise<{ choice: string; allows: boolean }>,
  ) {
    const own = this.#options.coordinated(caller);
    const { id } = this.#find(own, project);
    const words = this.#clean(caller, text);
    let ready = this.#check(caller, id, words);
    const pair = this.#pairs.pair(own.id, id);
    const sent = pair ? this.#countOf(pair, ready.wrote) : 1;
    let choice: string | undefined;
    if (!pair) {
      const answer = await ask(cardOf(ready.target, words));
      if (!answer.allows) return { sent: false as const, denied: true as const };
      choice = answer.choice;
      if (this.#clean(caller, text) !== words)
        throw refused("The message holds a secret now. Nothing was sent. Write it without that.");
      ready = this.#check(caller, id, words);
    }
    this.#deliver(caller, own, ready, words, sent, choice);
    this.#options.told(id);
    const { target } = ready;
    return {
      sent: true as const,
      project: { id, title: target.title },
      ...(isPaused(target) && { waits: true as const }),
    };
  }

  #find(own: StoredMission, wanted: string): Pick<StoredMission, "id"> {
    const all = this.#options.store.all();
    const byId = all.find(({ id }) => id === wanted.trim());
    if (byId) return byId;
    const name = plainName(wanted);
    const open = all
      .filter((one) => this.#options.isOpen(one))
      .map((one) => ({ one, name: plainName(one.title) }));
    const same = open.filter((one) => one.name === name);
    const others = same.filter(({ one }) => one.id !== own.id);
    const fits = others.length
      ? others
      : same.length
        ? same
        : open.filter((one) => one.one.id !== own.id && one.name.includes(name));
    const [first] = fits;
    if (!first)
      throw new ActionError(
        errorCode.notFound,
        "No project fits that name. Ask the person for the name of the project.",
      );
    if (fits.length === 1) return first.one;
    const listed = fits
      .slice(0, maxListed)
      .map(({ one: { id, title } }) => `“${title}” (${id})`)
      .join(", ");
    const more = fits.length > maxListed ? `, and ${fits.length - maxListed} more` : "";
    throw new ListingError(
      errorCode.notAllowed,
      `Several projects fit that name: ${listed}${more}. Give the id of the one that the person means, or ask them.`,
    );
  }

  /** The words as the other project gets them: without secrets, and with threads by their names. */
  #clean(caller: string, text: string): string {
    const { sessions } = this.#options;
    const written = sessions.conversation().scrub(caller, withThreadTitles(text));
    return sessions.hideGiven(written).trim();
  }

  /** What a message needs, now. Refused with the reason in one sentence. */
  #check(caller: string, id: string, words: string): Ready {
    const { store, coordinated, coordinator, isOpen } = this.#options;
    const own = coordinated(caller);
    const target = store.get(id);
    if (own.id === id) throw refused("This is the project you are in. Write to the person here.");
    if (!isOpen(own) || !isOpen(target))
      throw new ActionError(
        errorCode.sessionArchived,
        "The project is archived, so it neither sends nor gets messages.",
      );
    if (!takesMessages(own))
      throw refused("The person turned messages with other projects off in this project.");
    if (!takesMessages(target))
      throw refused(
        `The person turned messages with other projects off in the project “${target.title}”.`,
      );
    if (cutString(words, maxReportLength) !== words)
      throw new ActionError(
        "invalid_input",
        `The message is longer than ${maxReportLength} characters after secrets are hidden. Write a shorter one.`,
      );
    const notices = {
      from: noticeOf("From", own.title, words),
      sent: noticeOf("Sent to", target.title, words),
    };
    if (Object.values(notices).some((notice) => cutString(notice, maxNoticeLength) !== notice))
      throw new ActionError(
        "invalid_input",
        "The message has too many backticks in a row. Write it with fewer.",
      );
    if (unreadMessages(store.news(id)) >= maxUnreadMessages)
      throw new SessionLimitError(
        errorCode.limitReached,
        `The project “${target.title}” has ${maxUnreadMessages} messages that it did not read yet.`,
      );
    const session = coordinator(id);
    if (session === undefined)
      throw refused(
        `The project “${target.title}” has no chat now. The person has to open it first.`,
      );
    const wrote = this.#pairs.wrote({ id: own.id, session: caller }, { id, session });
    return { target, session, notices, wrote };
  }

  /** How many messages went without the person, with the next one. */
  #countOf(
    { sent, wrote: before }: NonNullable<ReturnType<MessageStore["pair"]>>,
    wrote: ReturnType<MessageStore["wrote"]>,
  ): number {
    const hasWritten = wrote.some((item, at) => item !== null && item !== before[at]);
    if (hasWritten) return 1;
    if (sent >= maxAlone)
      throw new SessionLimitError(
        errorCode.limitReached,
        `The two projects wrote ${maxAlone} messages to each other without the person. Tell the person so. The next one can go after they wrote in one of the two chats.`,
      );
    return sent + 1;
  }

  /** `choice` is what the person chose on a card. Without one the two projects are a pair. */
  #deliver(
    caller: string,
    own: StoredMission,
    { target, session, notices, wrote }: Ready,
    words: string,
    sent: number,
    choice: string | undefined,
  ): void {
    const { store, sessions, now } = this.#options;
    const at = now();
    const isWritten = sessions.addNotices(
      [
        { session, text: notices.from },
        ...(choice === undefined ? [{ session: caller, text: notices.sent }] : []),
      ],
      () => {
        store.addNews(target.id, { kind: "told", session: caller, text: words, at });
        if (choice === "always") this.#pairs.allow(own.id, target.id, at);
        this.#pairs.count(own.id, target.id, { sent, wrote });
      },
    );
    if (!isWritten)
      throw new ActionError(
        errorCode.sessionBusy,
        "One of the two chats is on another computer now, so nothing was sent.",
      );
  }
}
