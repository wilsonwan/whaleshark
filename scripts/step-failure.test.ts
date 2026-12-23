import { expect, test } from "vite-plus/test";
import { shownFailure, silentFailure } from "./step-failure.ts";

test("a long output is cut to its end", () => {
  const { message } = shownFailure("It failed.", {
    status: 1,
    stderr: "start" + "x".repeat(20_000) + "the reason",
  });
  expect(message).not.toContain("start");
  expect(message).toContain("xthe reason\n\nIt failed.");
  expect(message.length).toBeLessThan(17_000);
});

test("a program that could not start shows why, and one that wrote nothing shows only the summary", () => {
  const error = new Error("spawnSync keytool ENOENT");
  expect(shownFailure("It failed.", { status: null, error }).message).toContain(error.message);
  expect(shownFailure("It failed.", { status: 1 }).message).toBe("It failed.");
});

test("a download that would fail again is not blamed on the download", () => {
  const stderr = "Could not GET 'https://example.org/a'. Received status code 404 from server";
  expect(silentFailure("It failed.", { status: 1, stderr }).message).toBe("It failed.");
});
