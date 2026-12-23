import { expect, test } from "vite-plus/test";
import { agentItem } from "../test/timeline";
import { FollowedItems, keptLimits, KeptTimelines } from "./kept-timelines";

const cursor = { epoch: "e", seq: 1 };
const page = (count: number, text = "") => ({
  items: Array.from({ length: count }, (_, index) => agentItem(index + 1, text)),
  hasOlder: false,
});

test("a conversation keeps only its newest items, and says that older ones exist", () => {
  const kept = new KeptTimelines();
  kept.keep("s", { cursor, page: page(keptLimits.itemsEach + 5) });
  const held = kept.take("s")!;
  expect(held.page.items).toHaveLength(keptLimits.itemsEach);
  expect(held.page.items[0]!.seq).toBe(6);
  expect(held.page.hasOlder).toBe(true);
  expect(kept.take("s")).toBeUndefined();
});

test("the conversations left longest ago go first when there are too many of them", () => {
  const kept = new KeptTimelines();
  for (let index = 0; index <= keptLimits.sessions; index++)
    kept.keep(`s${index}`, { cursor, page: page(1) });
  expect(kept.take("s0")).toBeUndefined();
  expect(kept.take("s1")).toBeDefined();
});

test("all that is kept together stays below the limit of characters", () => {
  const kept = new KeptTimelines();
  const large = "x".repeat(keptLimits.charactersEach * 0.9);
  const fitting = Math.floor(keptLimits.characters / keptLimits.charactersEach / 0.9);
  for (let index = 0; index <= fitting; index++)
    kept.keep(`s${index}`, { cursor, page: page(2, large) });
  const held = Array.from({ length: fitting + 1 }, (_, index) => kept.take(`s${index}`));
  const characters = held.reduce(
    (all, one) => all + JSON.stringify(one?.page.items ?? []).length,
    0,
  );
  expect(held[0]).toBeUndefined();
  expect(held.at(-1)!.page.items).toHaveLength(1);
  expect(characters).toBeLessThan(keptLimits.characters);
  expect(characters).toBeGreaterThan(keptLimits.characters / 2);
});

test("a followed conversation holds the newest version of the items from its first page on", () => {
  const items = new FollowedItems();
  items.start({ items: [agentItem(5), agentItem(6)], hasOlder: true });
  items.add(agentItem(3, "Older", { rev: 7 }));
  items.add(agentItem(6, "Newer", { rev: 8 }));
  items.add(agentItem(6, "Late", { rev: 7 }));
  items.add(agentItem(9));
  expect(items.page()).toEqual({
    items: [agentItem(5), agentItem(6, "Newer", { rev: 8 }), agentItem(9)],
    hasOlder: true,
  });
});
