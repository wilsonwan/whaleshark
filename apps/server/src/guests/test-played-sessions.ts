import { errorCode, type SessionEntity, type TimelineItem } from "@whaleshark/protocol";
import type { Directory } from "../directory.ts";
import { MethodError } from "../method-error.ts";
import type { GuestsOptions } from "./index.ts";

type Follower = (change: { previous: number; seq: number; items: TimelineItem[] }) => void;

/** Sessions whose agents say what a test wants. What was said outlasts a restart of the server. */
export class PlayedSessions {
  readonly #items = new Map<string, TimelineItem[]>();
  #followers = new Map<string, Set<Follower>>();
  #directory: Directory | undefined;
  readonly #seq = new Map<string, number>();
  /** How often a session was looked into. */
  reads = 0;

  put(id: string, changes: Partial<SessionEntity["data"]> = {}): void {
    const data: SessionEntity["data"] = {
      agent: "fake",
      project: "project",
      title: "Fly the kite",
      created: 1,
      lastActivity: 1,
      state: "done",
      unread: false,
      request: null,
      ...changes,
    };
    this.#directory?.put({ kind: "session", id, data });
  }

  items(id: string): TimelineItem[] {
    return this.#items.get(id) ?? [];
  }

  say(id: string, text: string, more: { item?: string; streaming?: boolean } = {}): TimelineItem {
    const previous = this.#seq.get(id) ?? 0;
    const rev = previous + 1;
    this.#seq.set(id, rev);
    const all = this.items(id);
    const before = all.find((item) => item.id === more.item);
    const item = {
      id: more.item ?? `i-${rev}`,
      seq: before?.seq ?? rev,
      rev,
      time: 1,
      kind: "agent",
      author: "Otter",
      model: null,
      text,
      streaming: more.streaming ?? false,
    } as TimelineItem;
    this.#items.set(id, [...all.filter((one) => one !== before), item]);
    for (const follower of this.#followers.get(id) ?? [])
      follower({ previous, seq: rev, items: [item] });
    return item;
  }

  goBack(id: string, from: TimelineItem): void {
    const seq = (this.#seq.get(id) ?? 0) + 2;
    this.#seq.set(id, seq);
    this.#items.set(
      id,
      this.items(id).filter((item) => item.seq < from.seq),
    );
    for (const follower of this.#followers.get(id) ?? [])
      follower({ previous: seq - 1, seq, items: [] });
  }

  /** The sessions as a server that starts with this directory gives them. */
  start(directory: Directory, shared: (id: string) => void): GuestsOptions["sessions"] {
    this.#directory = directory;
    this.#followers = new Map();
    const followers = this.#followers;
    const subscribe = ({ session }: { session: string }, follower: Follower) => {
      this.reads++;
      const all = followers.get(session) ?? new Set();
      followers.set(session, all.add(follower));
      const items = this.items(session);
      const seq = this.#seq.get(session) ?? 0;
      return {
        result: { epoch: "e", seq, reset: true, older: false, items },
        unsubscribe: () => all.delete(follower),
      };
    };
    return {
      check(id) {
        if (!directory.get("session", id)) throw new MethodError(errorCode.notFound, "No session");
      },
      subscribe: subscribe as unknown as GuestsOptions["sessions"]["subscribe"],
      fetch: ({ session }) => ({ items: this.items(session), older: false }),
      sharedChanged: shared,
    };
  }
}
