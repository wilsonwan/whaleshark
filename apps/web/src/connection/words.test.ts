import { expect, test } from "vite-plus/test";
import type { MachineState } from "../desktop";
import { reasonOf, refusalOf, refusalWords, type Refusal } from "./words";
import cases from "./words-cases.json" with { type: "json" };

test.each(cases)("says $refusal as the phone does", ({ refusal, short, sentence, button }) => {
  const words = refusalWords[refusal as Refusal];
  const here = (text: string) => text.replace("{device}", "computer");
  expect(words.short).toBe(here(short));
  expect(words.sentence("office")).toBe(here(sentence));
  if (button) expect(words.button).toBe(button);
});

const at = { socket: "ssh://office", machine: "0123456789ab" };
const needs = (reason: string, message = "", keysOnly?: true) =>
  ({ state: "needs-person", reason, message, keysOnly, ...at }) as MachineState;

test("tells a computer that takes keys only from one that asks for a password", () => {
  expect(refusalOf(needs("auth"))).toBe("sign-in");
  expect(refusalOf(needs("auth", "", true))).toBe("not-let-in");
});

test("keeps what ssh printed for the details, and says what a person has to know", () => {
  expect(reasonOf(needs("auth", "ada@office: Permission denied (publickey)."))).toBeNull();
  expect(reasonOf(needs("host-key-unknown", "Host key verification failed."))).toBeNull();
  expect(reasonOf(needs("auth", "Sign-in timed out"))).toBe("Sign-in timed out");
  expect(reasonOf(needs("host-key-changed", "Someone may be in between."))).toBe(
    "Someone may be in between.",
  );
});
