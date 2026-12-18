import { expect, test } from "vite-plus/test";
import { createQueue } from "./queue";

function deferred() {
  let resolve!: (value: string) => void;
  const promise = new Promise<string>((done) => (resolve = done));
  return { promise, resolve };
}

const settle = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

test("no more than the queue's size run at once, and the rest start in order as each ends", async () => {
  const queue = createQueue(2);
  const tasks = [deferred(), deferred(), deferred(), deferred()];
  const started: number[] = [];
  const results = tasks.map((task, index) =>
    queue.run(() => {
      started.push(index);
      return task.promise;
    }, new AbortController().signal),
  );
  expect(started).toEqual([0, 1]);
  tasks[1]!.resolve("one");
  await settle();
  expect(started).toEqual([0, 1, 2]);
  tasks[0]!.resolve("zero");
  tasks[2]!.resolve("two");
  await settle();
  expect(started).toEqual([0, 1, 2, 3]);
  tasks[3]!.resolve("three");
  expect(await Promise.all(results)).toEqual(["zero", "one", "two", "three"]);
});

test("a task whose signal aborts while it waits never runs, and a failure frees its place", async () => {
  const queue = createQueue(1);
  const first = deferred();
  const started: string[] = [];
  const gone = new AbortController();
  void queue
    .run(() => {
      started.push("first");
      return first.promise.then(() => Promise.reject(new Error("failed")));
    }, new AbortController().signal)
    .catch(() => {});
  void queue.run(() => {
    started.push("gone");
    return Promise.resolve("gone");
  }, gone.signal);
  const last = queue.run(() => {
    started.push("last");
    return Promise.resolve("last");
  }, new AbortController().signal);
  gone.abort();
  first.resolve("");
  expect(await last).toBe("last");
  expect(started).toEqual(["first", "last"]);
});
