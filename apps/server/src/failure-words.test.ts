import { expect, test } from "vite-plus/test";
import { acpTexts } from "./acp-texts.ts";
import { failureInWords, noErrorGiven, unexpectedExit } from "./failure-words.ts";

const why = (words: string) => failureInWords(words, { name: "Pi", computer: "office" });

test.each([
  ["FATAL ERROR: Reached heap limit Allocation failed", "it ran out of memory on office."],
  ["write failed: ENOSPC: no space left on device", "the disk of office is full."],
  ["API Error: 400 prompt is too long: 210000 tokens", "the conversation is too long"],
  ["This model's maximum context length is 128000 tokens", "the conversation is too long"],
  ["Your credit balance is too low", "its account has no credit left."],
  ["The model `large-9` does not exist", "this model is not available."],
  ["429 Too Many Requests", "too many requests in a short time."],
  ['API Error: 529 {"error":{"type":"overloaded_error"}}', "its service is too busy right now."],
  ["500 Internal Server Error", "its service has a problem right now."],
  ["TypeError: fetch failed", "it could not reach its service."],
  ["connect ECONNREFUSED 10.0.0.1:443", "it could not reach its service."],
])("%s is said in plain words", (words, expected) => {
  expect(why(words)).toMatch(/^The agent stopped: /u);
  expect(why(words)).toContain(expected);
});

test("an agent that ended by itself is told apart from one that the computer ended", () => {
  expect(why(unexpectedExit({ code: 1, signal: null }))).toBe("The agent stopped unexpectedly.");
  for (const exit of [
    { code: null, signal: "SIGKILL" },
    { code: 137, signal: null },
  ])
    expect(why(unexpectedExit(exit))).toBe(
      "The agent was stopped, most likely because office ran out of memory.",
    );
  expect(why(noErrorGiven)).toBe("The agent stopped and gave no reason.");
});

test("a sentence of Whaleshark is the reason as it is", () => {
  expect(why(acpTexts.didNotAnswer("Pi"))).toBe("Pi did not answer in time.");
  expect(why(acpTexts.modelSwitch("Pi"))).toBe(
    "Pi does not switch its model through Whaleshark yet.",
  );
});

test.each([
  "Something odd happened",
  'Pi failed: {"code":17}',
  "Pi failed in /home/robin/work",
  "Pi failed\nat run",
  `Pi ${"went on ".repeat(40)}`,
  "Pirate ships are not supported",
  "The tests of the memory game failed",
])("%s gives no reason", (words) => {
  expect(why(words)).toBeUndefined();
});

test("explains conversation locks and leaves unrelated locks alone", () => {
  for (const error of [
    "Thread already has an active writer",
    "Session ID tide is already in use",
    "Conversation is locked by another process",
  ]) {
    expect(why(error)).toBe(
      "Another program has this conversation open. Close it there and try again.",
    );
  }
  expect(why("Database is locked by another process")).toBeUndefined();
});
