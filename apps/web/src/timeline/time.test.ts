import { expect, test } from "vite-plus/test";
import { T0 } from "../test/sessions";
import { fullTime, messageTime } from "./time";

// T0 is Wednesday 18 March 2026, 12:00, local time.

test("a time today reads as the clock", () => {
  expect(messageTime(new Date(2026, 2, 18, 11, 39).getTime(), T0)).toBe("11:39");
  expect(messageTime(new Date(2026, 2, 18, 0, 5).getTime(), T0)).toBe("00:05");
});

test("an earlier day this year reads with its date", () => {
  expect(messageTime(new Date(2026, 2, 12, 11, 39).getTime(), T0)).toBe("12 Mar 11:39");
  expect(messageTime(new Date(2026, 0, 1, 23, 59).getTime(), T0)).toBe("1 Jan 23:59");
});

test("a time before this year reads with its year", () => {
  expect(messageTime(new Date(2025, 2, 12, 11, 39).getTime(), T0)).toBe("12 Mar 2025 11:39");
});

test("the full date and time", () => {
  expect(fullTime(new Date(2025, 2, 12, 11, 39, 5).getTime())).toBe(
    "Wednesday 12 March 2025, 11:39:05",
  );
});
