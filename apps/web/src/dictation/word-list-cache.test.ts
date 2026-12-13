import type { Result } from "@whaleshark/protocol";
import { expect, test, vi } from "vite-plus/test";
import { ok, type Outcome } from "../sessions/project-actions";
import { wordListCache } from "./word-list-cache";

function setup() {
  const pending: Array<(terms: string[]) => void> = [];
  const read = vi.fn(
    (project: string | null) =>
      new Promise<Outcome<Result<"dictation.wordList">>>((resolve) => {
        pending.push((names) =>
          resolve(
            ok({
              project,
              limit: 500,
              terms: names.map((term) => ({ id: term, term, heardAs: [], updated: 1 })),
            }),
          ),
        );
      }),
  );
  const cache = wordListCache(read);
  const list = cache.wordList(null);
  const notify = vi.fn();
  const stop = list.subscribe(notify);
  async function reply(term: string) {
    pending.shift()!([term]);
    await Promise.resolve();
  }
  return { cache, list, notify, stop, read, reply };
}

test("new readers share both a settled snapshot and a pending refresh", async () => {
  const { cache, list, read, reply, stop } = setup();
  await reply("before");
  const previous = list.snapshot();
  const other = cache.wordList(null);
  const off = other.subscribe(vi.fn());
  expect(read).toHaveBeenCalledOnce();
  list.refresh();
  const third = other.subscribe(vi.fn());
  expect(other.snapshot()).toBe(previous);
  expect(read).toHaveBeenCalledTimes(2);
  stop();
  off();
  expect(other.snapshot()).toBe(previous);
  await reply("after");
  expect(other.snapshot()).toMatchObject({ value: { terms: [{ term: "after" }] } });
  expect(read).toHaveBeenCalledTimes(2);
  third();
  expect(list.snapshot()).toBeNull();
  cache.changed(null);
  expect(read).toHaveBeenCalledTimes(2);
});

test("a burst during a pending read causes one follow-up and clears the dirty flag", async () => {
  const { list, read, reply, notify } = setup();
  list.refresh();
  list.refresh();
  expect(read).toHaveBeenCalledOnce();
  await reply("stale");
  expect(notify).not.toHaveBeenCalled();
  expect(list.snapshot()).toBeNull();
  expect(read).toHaveBeenCalledTimes(2);
  await reply("fresh");
  expect(notify).toHaveBeenCalledOnce();
  expect(read).toHaveBeenCalledTimes(2);
  list.refresh();
  await reply("latest");
  expect(read).toHaveBeenCalledTimes(3);
  expect(notify).toHaveBeenCalledTimes(2);
});

test("unused pending lists disappear even when a change arrives before the reply", async () => {
  const { cache, list, read, reply, stop, notify } = setup();
  list.refresh();
  stop();
  await reply("unused");
  cache.changed(null);
  expect(list.snapshot()).toBeNull();
  expect(notify).not.toHaveBeenCalled();
  expect(read).toHaveBeenCalledOnce();
  const off = list.subscribe(notify);
  expect(read).toHaveBeenCalledTimes(2);
  off();
  cache.reset();
  cache.changed(null);
  expect(read).toHaveBeenCalledTimes(2);
});

test("reset announces loading immediately and ignores the old connection and its dirty flag", async () => {
  const { cache, list, read, reply, notify } = setup();
  await reply("old");
  list.refresh();
  list.refresh();
  cache.reset();
  expect(list.snapshot()).toBeNull();
  expect(notify).toHaveBeenCalledTimes(2);
  expect(read).toHaveBeenCalledTimes(3);
  await reply("obsolete");
  expect(notify).toHaveBeenCalledTimes(2);
  expect(list.snapshot()).toBeNull();
  await reply("new");
  expect(notify).toHaveBeenCalledTimes(3);
  expect(list.snapshot()).toMatchObject({ value: { terms: [{ term: "new" }] } });
  expect(read).toHaveBeenCalledTimes(3);
});
