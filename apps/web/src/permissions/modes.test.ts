import { describe, expect, test } from "vite-plus/test";
import { modeName, startingMode } from "./modes";

describe("the mode a new session starts in", () => {
  test("is the preferred mode when the agent offers it", () => {
    expect(startingMode(["ask", "auto", "full-access"], "auto")).toBe("auto");
  });

  test("is the most permissive offered mode below the preferred one", () => {
    expect(startingMode(["ask", "accept-edits", "full-access"], "auto")).toBe("accept-edits");
  });

  test("is the least permissive offered mode when none is below the preferred one", () => {
    expect(startingMode(["accept-edits", "full-access"], "ask")).toBe("accept-edits");
  });

  test("prefers full access when there are no settings, or their mode is unknown", () => {
    expect(startingMode(["ask", "full-access"], null)).toBe("full-access");
    expect(startingMode(["ask", "accept-edits"], "plan")).toBe("accept-edits");
  });

  test("is none when nothing is offered", () => {
    expect(startingMode([], "ask")).toBeNull();
  });
});

test("a mode this app does not know is named by its id", () => {
  expect(modeName("accept-edits")).toBe("Accept edits");
  expect(modeName("yolo")).toBe("yolo");
});
