import type { Cursor } from "@whaleshark/protocol";
import type { TimelineItem, TimelinePage } from "../timeline";

export const keptLimits = {
  sessions: 20,
  itemsEach: 100,
  /** Of the items as JSON text. A character takes at most two bytes of memory. */
  charactersEach: 1_000_000,
  characters: 8_000_000,
};

/** The newest items of a session that is followed, from its newest page on. */
export class FollowedItems {
  #items = new Map<string, TimelineItem>();
  #from = 0;

  start({ items, hasOlder }: TimelinePage) {
    this.#items = new Map(items.map((item) => [item.id, item]));
    this.#from = hasOlder ? Math.min(...items.map((item) => item.seq)) : 0;
  }

  add(item: TimelineItem) {
    const before = this.#items.get(item.id);
    if (item.seq >= this.#from && (!before || before.rev < item.rev))
      this.#items.set(item.id, item);
  }

  page(): TimelinePage {
    return {
      items: [...this.#items.values()].sort((a, b) => a.seq - b.seq),
      hasOlder: this.#from > 0,
    };
  }
}

export interface KeptTimeline {
  cursor: Cursor;
  page: TimelinePage;
}

/** The ends of the conversations left last, in memory only. */
export class KeptTimelines {
  #kept = new Map<string, KeptTimeline & { characters: number }>();
  #characters = 0;

  keep(session: string, { cursor, page }: KeptTimeline) {
    this.drop(session);
    let characters = 0;
    let first = page.items.length;
    while (first > 0 && page.items.length - first < keptLimits.itemsEach) {
      const more = characters + JSON.stringify(page.items[first - 1]).length;
      if (more > keptLimits.charactersEach) break;
      characters = more;
      first--;
    }
    if (first === page.items.length) return;
    const newest = { items: page.items.slice(first), hasOlder: page.hasOlder || first > 0 };
    this.#kept.set(session, { cursor, page: newest, characters });
    this.#characters += characters;
    for (const oldest of this.#kept.keys()) {
      if (this.#kept.size <= keptLimits.sessions && this.#characters <= keptLimits.characters)
        return;
      this.drop(oldest);
    }
  }

  take(session: string): KeptTimeline | undefined {
    const kept = this.#kept.get(session);
    this.drop(session);
    return kept;
  }

  drop(session: string) {
    this.#characters -= this.#kept.get(session)?.characters ?? 0;
    this.#kept.delete(session);
  }

  clear() {
    this.#kept.clear();
    this.#characters = 0;
  }
}
