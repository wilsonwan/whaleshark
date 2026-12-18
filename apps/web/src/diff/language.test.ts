import { expect, test } from "vite-plus/test";
import { languageForPath } from "./language";

test("a file's language comes from its extension, or its whole name", () => {
  expect(languageForPath("packages/ssh/src/tunnel.ts")).toBe("ts");
  expect(languageForPath("src/App.TSX")).toBe("tsx");
  expect(languageForPath("include/tunnel.h")).toBe("c");
  expect(languageForPath("Makefile")).toBe("make");
  expect(languageForPath("deploy/Dockerfile")).toBe("docker");
  expect(languageForPath("C:\\work\\main.py")).toBe("py");
  expect(languageForPath("LICENSE")).toBe("license");
  expect(languageForPath("notes.txt")).toBeNull();
  expect(languageForPath("trailing.")).toBeNull();
  expect(languageForPath("fixtures/widgets.zorb")).toBe("zorb");
});
