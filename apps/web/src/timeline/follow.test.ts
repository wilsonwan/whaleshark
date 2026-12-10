import { describe, expect, test } from "vite-plus/test";
import { distanceFromEnd, followDistance, nextFollowing } from "./follow";

const scroll = (previousTop: number, top: number, distance: number) =>
  ({ kind: "user-scroll", previousTop, top, distanceFromEnd: distance }) as const;

describe("following the end", () => {
  test("content that grows keeps following, and never stops it", () => {
    expect(nextFollowing(true, { kind: "grow" })).toBe(true);
    expect(nextFollowing(false, { kind: "grow" })).toBe(false);
  });

  test("the user's scroll away from the end stops following", () => {
    expect(nextFollowing(true, { kind: "user-away" })).toBe(false);
    expect(nextFollowing(true, scroll(1000, 900, 100))).toBe(false);
    // Even a small step towards the start stops it.
    expect(nextFollowing(true, scroll(1000, 990, 10))).toBe(false);
  });

  test(`a return to within ${followDistance}px of the end starts following again`, () => {
    expect(nextFollowing(false, scroll(400, 900, followDistance + 1))).toBe(false);
    expect(nextFollowing(false, scroll(400, 950, followDistance))).toBe(true);
    expect(nextFollowing(false, scroll(400, 1000, 0))).toBe(true);
  });

  test("a scroll that stays far from the end leaves following as it was", () => {
    expect(nextFollowing(true, scroll(400, 500, 300))).toBe(true);
    expect(nextFollowing(false, scroll(400, 500, 300))).toBe(false);
  });

  test("jumping to the latest item follows", () => {
    expect(nextFollowing(false, { kind: "jump" })).toBe(true);
  });

  test("the distance from the end", () => {
    expect(distanceFromEnd({ scrollTop: 100, scrollHeight: 1000, clientHeight: 400 })).toBe(500);
    expect(distanceFromEnd({ scrollTop: 600, scrollHeight: 1000, clientHeight: 400 })).toBe(0);
  });
});
