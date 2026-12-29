import {
  maxMessageAttachmentBytes,
  maxMessageAttachments,
  maxMessageLength,
  startsWithCommand,
} from "@whaleshark/protocol";
import type { StoredAttachment } from "../attachments/store.ts";
import type { TurnInput } from "../live-session.ts";
import type { QueuedEntry } from "../session-store.ts";
import type { SessionClock } from "../timeline.ts";
import { characters } from "../tools/catalogue.ts";

/** How long after a message of the person to a coordinator its agent gets it at the earliest. */
export const gatherMs = 900;

export const togetherNote =
  "[From Whaleshark, not written by the person] The person sent the following right after the message above, before you had begun: read all of it first, then answer everything together in one message.";

const onlyFiles = "(only files, no words)";

export interface Words {
  text: string;
  attachments: readonly StoredAttachment[];
}

/** A message of the person that goes to the agent with the one that began the turn. */
export interface Joined extends Words {
  /** What the agent has to know before it reads the message. */
  aside?: string | undefined;
}

export interface Waiting extends Words {
  entry: QueuedEntry;
}

/** Whether the person wrote what begins the turn, so that more of theirs can go with it. */
export const takesMore = (input: TurnInput): boolean =>
  input.kind === "message" &&
  !input.automatic &&
  !input.origin &&
  !input.forwarded &&
  input.report === undefined &&
  !input.replacingDenial &&
  !startsWithCommand(input.text);

const isPersons = ({ origin, forwarded, schedule, job, watch, passing }: QueuedEntry) =>
  !origin && !forwarded && !schedule && !job && !watch && !passing;

const bytesOf = (files: readonly StoredAttachment[]) =>
  files.reduce((sum, { size }) => sum + size, 0);

/** What the person sends after the message that began a turn, until the agent gets that message. */
export class Together {
  readonly #until: number;
  readonly #earlier: ReadonlySet<string>;
  readonly #waits = new Set<() => void>();
  /** What the agent gets with the first message, also when another agent has to take the turn. */
  joined: readonly Joined[] = [];

  /** `earlier` has what already waited in the queue when the turn began. */
  constructor(until: number, earlier: readonly QueuedEntry[]) {
    this.#until = until;
    this.#earlier = new Set(earlier.map(({ id }) => id));
  }

  isOver(clock: SessionClock): boolean {
    return clock.now() >= this.#until;
  }

  wait(clock: SessionClock): Promise<void> {
    return new Promise((resolve) => {
      const end = () => {
        clock.clearTimeout(timer);
        this.#waits.delete(end);
        resolve();
      };
      const timer = clock.setTimeout(end, this.#until - clock.now());
      this.#waits.add(end);
    });
  }

  endWait(): void {
    for (const end of this.#waits) end();
  }

  /**
   * The messages of the queue that go with `first`, in their order. One of the person that cannot
   * ends the row, so that none overtakes it. `read` gives nothing for one whose files are gone.
   */
  among(
    queue: readonly QueuedEntry[],
    first: Words,
    canSteer: boolean,
    read: (entry: QueuedEntry) => Words | undefined,
  ): Waiting[] {
    const all = [first, ...this.joined];
    let length = all.reduce((sum, { text }) => sum + characters(text), 0);
    const files = all.flatMap(({ attachments }) => attachments);
    const found: Waiting[] = [];
    for (const entry of queue) {
      const waitedBefore = entry.kind !== "steer" && this.#earlier.has(entry.id);
      if (waitedBefore || !isPersons(entry)) continue;
      if (entry.kind !== "steer" && (canSteer || entry.kind !== "follow-up")) break;
      const words = read(entry);
      if (!words || startsWithCommand(words.text)) break;
      length += characters(words.text);
      files.push(...words.attachments);
      if (
        length > maxMessageLength ||
        files.length > maxMessageAttachments ||
        bytesOf(files) > maxMessageAttachmentBytes
      )
        break;
      found.push({ entry, ...words });
    }
    return found;
  }
}

type Read = Pick<Joined, "aside" | "text">;

const paragraphs = (parts: readonly (string | undefined)[]) =>
  parts.filter((part) => part !== undefined).join("\n\n");

const read = ({ aside, text }: Read) => [aside, /\S/u.test(text) ? text : onlyFiles];

const row = (first: string, joined: readonly Read[]) =>
  paragraphs([first, togetherNote, ...joined.flatMap(read)]);

/** What stands before the next message, for an agent that has none of these. */
export const beforeTheNext = (first: Read, others: readonly Read[]) =>
  row(paragraphs(read(first)), others);

/** What the agent reads: the first message as it is, and then the others, each after its aside. */
export const togetherText = (first: string, joined: readonly Joined[]) =>
  joined.length ? row(first, joined) : first;

/** What stands before the last joined message, for a server that starts again before a turn began. */
export function beforeTheLast(first: Words, joined: readonly Joined[]) {
  const earlier = joined.slice(0, -1);
  return {
    text: row(first.text, earlier),
    attachments: [first, ...earlier].flatMap(({ attachments }) => attachments.map(({ id }) => id)),
  };
}
