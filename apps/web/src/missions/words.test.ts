import { expect, test } from "vite-plus/test";
import type { MissionPart } from "@whaleshark/protocol";
import { session } from "../test/sessions";
import { lasting, partTone, partWords, progressWords } from "./words";

const minute = 60_000;
const part = (state: string, fields: Partial<MissionPart> = {}): MissionPart => ({
  id: "part",
  title: "Basket",
  detail: "",
  state,
  note: "",
  session: "s",
  pullRequests: [],
  updatedAt: 0,
  ...fields,
});

test("a time that lasts is short", () => {
  expect([0, 6 * minute, 90 * minute, 24 * 60 * minute, 50 * 60 * minute].map(lasting)).toEqual([
    "just now",
    "6 min",
    "1 h",
    "1 day",
    "2 days",
  ]);
});

test("how far a project is, is said in parts", () => {
  expect(progressWords({ done: 14, total: 19 })).toBe("14 of 19 parts done");
  expect(progressWords({ done: 0, total: 0 })).toBe("No parts yet");
});

test("a part says what matters about it now", () => {
  const now = 100 * minute;
  const works = session("s", { state: "working", workingSince: now - 24 * minute });
  expect(partWords(part("working", { note: "Testing" }), works, now)).toBe("Testing · 24 min");
  expect(partWords(part("checking"), session("s", { state: "done" }), now)).toBe("Being checked");
  const failed = session("s", { state: "error" });
  expect(partTone(part("working"), failed)).toBe("failed");
  expect(partWords(part("working", { note: "Testing" }), failed, now)).toBe(
    "Stopped with an error",
  );
  const pulls = { pullRequests: [{ number: 7, state: "merged" as const }] };
  expect(partWords(part("done", pulls), undefined, now)).toBe("#7");
});

test("a state that a newer server knows is shown as one to come", () => {
  expect(partTone(part("paused"))).toBe("next");
});
