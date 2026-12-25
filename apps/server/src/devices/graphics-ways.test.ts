import { expect, test } from "vite-plus/test";
import { TestClock } from "../test-sessions.ts";
import { GraphicsWays } from "./graphics-ways.ts";
import { ForgottenNotes } from "./test-platform.ts";

const hour = 60 * 60_000;
const day = 24 * hour;

test("a crash of the fast way counts for a day, and for a week when it comes again at once", () => {
  const clock = new TestClock();
  const ways = new GraphicsWays(new ForgottenNotes(), clock, () => {});
  expect(ways.next()).toBe("host");
  expect(ways.afterCrash("host")).toBe("swangle");
  clock.advance(day - hour);
  expect(ways.next()).toBe("swangle");
  expect(ways.afterCrash("swangle")).toBe("host");
  expect(ways.next()).toBe("swangle");
  clock.advance(hour);
  expect(ways.next()).toBe("host");
  clock.advance(23 * hour);
  expect(ways.next()).toBe("host");
  ways.afterCrash("host");
  clock.advance(7 * day - hour);
  expect(ways.next()).toBe("swangle");
  clock.advance(hour);
  expect(ways.next()).toBe("host");
  clock.advance(day);
  ways.afterCrash("host");
  clock.advance(day);
  expect(ways.next()).toBe("host");
});
