import { expect, test } from "vite-plus/test";
import { KeptAnswers } from "./kept-answers.ts";

test("asks once for callers at the same time, and again when the answer is too old", async () => {
  let now = 0;
  let asked = 0;
  const answers = new KeptAnswers<number>(() => now);
  const get = (question = "a") =>
    answers.get(
      question,
      async () => ++asked,
      () => 100,
    );
  expect(await Promise.all([get(), get(), get()])).toEqual([1, 1, 1]);
  expect(await get("b")).toBe(2);
  now = 99;
  expect(await get()).toBe(1);
  now = 100;
  expect(await get()).toBe(3);
});

test("keeps neither a failure nor an answer that says so, and asks one after the other", async () => {
  const answers = new KeptAnswers<string>(() => 0);
  let atOnce = 0;
  let asked = 0;
  const get = () =>
    answers.get(
      "a",
      async () => {
        expect(++atOnce).toBe(1);
        await Promise.resolve();
        atOnce--;
        if (++asked === 1) throw new Error("no");
        return `answer ${asked}`;
      },
      (answer) => (answer === "answer 2" ? 0 : 100),
    );
  const all = await Promise.allSettled([get(), get(), get(), get()]);
  expect(all.map((one) => (one.status === "fulfilled" ? one.value : "failed"))).toEqual([
    "failed",
    "answer 2",
    "answer 3",
    "answer 3",
  ]);
});
