import { expect, test } from "vite-plus/test";
import server from "../apps/server/package.json";
import { checkVersion } from "./release-version.ts";

test("the Android app and the bundled server have the same version", () => {
  checkVersion(server.version);
});

test("a release must match the app version without a tag prefix", () => {
  checkVersion("1.0.1", "1.0.1");
  expect(() => checkVersion("2.0.1", "1.0.1")).toThrow(
    "The release is 2.0.1, but the app is 1.0.1.",
  );
  expect(() => checkVersion("v1.0.1", "1.0.1")).toThrow(
    "The release is v1.0.1, but the app is 1.0.1.",
  );
});

test("a bad input cannot write extra lines or unbounded text to the log", () => {
  expect(() => checkVersion("\n" + "a".repeat(64), "1.0.1")).toThrow(
    `The release is ?${"a".repeat(63)}, but the app is 1.0.1.`,
  );
});
