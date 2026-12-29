import { expect, test } from "vite-plus/test";
import { catalogueOf } from "./tools/find-tools.ts";
import { firstTools } from "./tools/first-tools.ts";
import { toolWords } from "./tool-words.ts";

const ending = "b0ff39dc47de5a914493";

test("every tool of ours has words of what the agent does", () => {
  const names = [...catalogueOf(firstTools()).entries.keys()];
  const words = new Map(names.map((name) => [name, toolWords(`mcp__whaleshark__${name}`)]));
  expect(names.filter((name) => !words.get(name))).toEqual([]);
  for (const text of words.values()) {
    expect(text).toMatch(/^[A-Z][a-z]*ing\b[^_]*$/u);
    expect(text!.length).toBeLessThanOrEqual(60);
  }
});

test.each([
  "mcp__whaleshark__show_page",
  "whaleshark.show_page",
  "whaleshark__show_page",
  "whaleshark_show_page",
  `whaleshark${ending}-show_page`,
  `whaleshark${ending}__show_page`,
])("%s is ours", (name) => expect(toolWords(name)).toBe("Making a visual"));

test.each([
  "mcp__whaleshark-notes__show_page",
  "mcp__my_whaleshark__show_page",
  "mcp__whaleshark_notes__browser_go",
  "whaleshark-notes-show_page",
  "whaleshark-show_page",
  "whaleshark-browser__act",
  "whalesharks_show_page",
  "show_page",
  "mcp__whaleshark__not_there",
  "constructor",
])("%s is not a tool of ours", (name) => expect(toolWords(name)).toBeUndefined());

test("one that asks for more than its family has words of its own", () => {
  expect(toolWords("whaleshark.browser_open")).toBe("Opening a page in the browser");
  expect(toolWords("whaleshark.device_read")).toBe("Using a device");
  expect(toolWords("whaleshark.device_install_tools")).toBe("Installing the Android tools");
  expect(toolWords("tool_search_tool")).toBe("Getting ready");
});
