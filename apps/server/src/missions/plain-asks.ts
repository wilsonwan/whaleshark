import {
  missionLimits,
  withThreadTitles,
  type MissionAsk,
  type TimelineItem,
} from "@whaleshark/protocol";
import { cutString } from "../item-size.ts";
import { MethodError } from "../method-error.ts";
import { plainQuestion, shortQuestion } from "./plain-question.ts";
import { quietWords } from "./quiet-words.ts";
import { askedInWords, type Member, type MissionStore } from "./store.ts";
import { fence, maxReportLength, unfenced } from "./words.ts";

interface Host {
  store: Pick<MissionStore, "asks" | "forgetAsked" | "news">;
  /** The news that a running turn carries, which stays. */
  carried: (mission: string) => readonly number[];
  /** The items of a session, the newest first. */
  newest: (session: string) => Iterable<TimelineItem>;
  itemKind: (session: string, item: string) => string | undefined;
  clean: (text: string) => string;
  /** Throws when nothing more may wait for the person. */
  open: (mission: string, ask: Omit<MissionAsk, "id" | "at">) => void;
  close: (mission: string, ask: string) => void;
  isAnswering: (ask: string) => boolean;
  log: (line: string) => void;
}

const withCard = `${askedInWords}, and the person sees it as a card in the chat. If you can answer it from what you know, and it is not one for the person, answer it with mission_follow_up: the card then goes away. Otherwise neither repeat it nor open another ask for it, and say nothing about it: if there is nothing else to tell, write only ${quietWords}.`;
const withoutCard = `${askedInWords}. The person has no card for it, as too much waits for them already. If it is not one for them, answer it with mission_follow_up. Otherwise tell them.`;

const report = (words: string) => fence("report of an agent", words);

/** The questions that threads end their turn with in plain words, as cards for the person. */
export class PlainAsks {
  readonly #host: Host;

  constructor(host: Host) {
    this.#host = host;
  }

  /** Those of a mission. Such an ask loses its session, and keeps the item, when that is deleted. */
  #of(mission: string): MissionAsk[] {
    return this.#host.store.asks(mission).filter((ask) => {
      if (ask.kind !== "question" || !ask.blocks || ask.choices.length) return false;
      if (ask.part === null || ask.item === null) return false;
      if (ask.session === null) return true;
      const kind = this.#host.itemKind(ask.session, ask.item);
      return kind === undefined || kind === "agent";
    });
  }

  /**
   * Opens a card for the question that the last message of a session ends with. Gives what the
   * coordinator is told, or undefined when there is no question.
   */
  ask({ mission, session, part }: Member, shown: string): string | undefined {
    const message = this.#lastMessage(session);
    const question = message && plainQuestion(message.text);
    if (!question) return undefined;
    const text = shortQuestion(
      this.#host.clean(withThreadTitles(question)).trim(),
      missionLimits.ask,
    );
    const isOpen = this.#of(mission).some(({ item }) => item === message.id);
    if (!isOpen) this.end(mission, session);
    const hasCard =
      isOpen ||
      this.#try(() =>
        this.#host.open(mission, {
          kind: "question",
          text,
          choices: [],
          blocks: true,
          part,
          session,
          item: message.id,
        }),
      );
    const intro = hasCard ? withCard : withoutCard;
    const words = unfenced(this.#host.clean(shown + message.text)).trim();
    const room = maxReportLength - intro.length - report("").length;
    if (words.length <= room) return `${intro}\n${report(words)}`;
    const end = `\n…\n${unfenced(text)}`;
    return `${intro}\n${report(cutString(words, room - end.length) + end)}`;
  }

  #lastMessage(session: string) {
    for (const item of this.#host.newest(session)) {
      if (item.kind === "agent") return item;
      if (item.kind === "user") return undefined;
    }
    return undefined;
  }

  /** What a session asked no longer waits for an answer, as it goes on, is resolved or is gone. */
  end(mission: string, session: string): void {
    this.#host.store.forgetAsked(mission, session, this.#host.carried(mission));
    this.#close(
      mission,
      this.#of(mission).filter((ask) => ask.session === session || ask.session === null),
    );
  }

  /** One that is being answered goes with the answer. */
  #close(mission: string, asks: readonly MissionAsk[]): void {
    for (const { id } of asks)
      if (!this.#host.isAnswering(id)) this.#try(() => this.#host.close(mission, id));
  }

  /** The same for all that went on, or were resolved, while this version of the server was off. */
  tidy(mission: string, openParts: ReadonlySet<string>): void {
    for (const { part, session, item } of this.#of(mission))
      if (session === null || !openParts.has(part!) || this.#lastMessage(session)?.id !== item)
        this.end(mission, session ?? "");
  }

  /** The cards of which the coordinator has not read yet. */
  untold(mission: string): Set<string> {
    const sessions = new Set(
      this.#host.store
        .news(mission)
        .flatMap(({ kind, session, text }) =>
          kind === "waits" && text.startsWith(askedInWords) ? session : [],
        ),
    );
    return new Set(
      sessions.size
        ? this.#of(mission).flatMap(({ id, session }) => (sessions.has(session) ? id : []))
        : [],
    );
  }

  #try(change: () => void): boolean {
    try {
      change();
      return true;
    } catch (error) {
      if (!(error instanceof MethodError)) throw error;
      this.#host.log(`Could not change what a project asks the person: ${error.code}`);
      return false;
    }
  }
}
