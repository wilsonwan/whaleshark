import { describe, expect, test } from "vite-plus/test";
import { z } from "zod";
import { ExitError } from "../exit.ts";
import {
  Catalogue,
  catalogueProblem,
  defineTool,
  encodedBytes,
  listed,
  maxCoreListBytes,
  maxSchemaBytes,
  textInput,
  type ToolEntry,
} from "./catalogue.ts";
import { catalogueOf } from "./find-tools.ts";
import { firstTools } from "./first-tools.ts";
import { testTools } from "./test-catalogue.ts";

function entry(fields: Partial<ToolEntry> = {}): ToolEntry {
  return defineTool({
    name: "sample_tool",
    title: "A sample",
    description: "Does nothing.",
    area: "samples",
    input: z.object({ text: textInput(10) }),
    core: false,
    askFirst: false,
    needsTurn: false,
    run: () => ({ text: "Done." }),
    ...fields,
  });
}

function entryWithSchemaBytes(bytes: number): ToolEntry {
  const base = encodedBytes(
    listed(entry({ input: z.object({}).meta({ description: "" }) })).inputSchema,
  );
  return entry({ input: z.object({}).meta({ description: "d".repeat(bytes - base) }) });
}

function coreListingOfBytes(count: number, bytes: number): ToolEntry[] {
  const entries = Array.from({ length: count }, (_, index) =>
    entry({ name: `core_${index}`, core: true, description: "d" }),
  );
  const extra = bytes - encodedBytes({ tools: entries.map(listed) });
  const whales = Math.floor(extra / count / 4);
  const rest = extra - count * whales * 4;
  return entries.map((each, index) => ({
    ...each,
    description: `d${"🐋".repeat(whales)}${index === 0 ? "d".repeat(rest) : ""}`,
  }));
}

describe("the catalogue check", () => {
  test("the production catalogue passes, with its six core tools", () => {
    const catalogue = catalogueOf(firstTools());
    expect(catalogueProblem([...catalogue.entries.values()])).toBeUndefined();
    expect(catalogue.entries.has("browser_open")).toBe(true);
    expect(catalogue.entries.has("browser_screenshot")).toBe(true);
    expect(catalogue.entries.has("browser_act")).toBe(true);
    expect(catalogue.entries.has("browser_read")).toBe(true);
    expect(catalogue.entries.get("mcp_add_server")).toMatchObject({
      area: "settings",
      core: false,
      needsTurn: true,
      askFirst: true,
      asksPerson: true,
    });
    expect(catalogue.entries.has("mission_folder")).toBe(true);
    expect(catalogue.entries.has("mission_message")).toBe(true);
    expect(catalogue.entries.has("pull_request_watch")).toBe(true);
    expect(catalogue.core.map((each) => each.name)).toEqual([
      "find_tools",
      "show_message",
      "keep_working",
      "show_page",
      "check_page",
      "show_proof",
    ]);
  });

  test("the test catalogue passes too, and keeps its tools out of the core", () => {
    const catalogue = catalogueOf(testTools());
    expect(catalogue.core.map((each) => each.name)).toEqual([
      "find_tools",
      "show_message",
      "keep_working",
      "show_page",
      "check_page",
      "show_proof",
    ]);
    expect(catalogue.entries.has("session_propose_move")).toBe(true);
    expect(catalogue.entries.has("browser_screenshot")).toBe(true);
    expect(catalogue.entries.size).toBe(
      process.platform === "linux" && ["x64", "arm64"].includes(process.arch) ? 107 : 100,
    );
  });

  test("a name is 1 to 40 lowercase ASCII letters, digits and underscores, starting with a letter", () => {
    expect(catalogueProblem([entry({ name: `a${"b".repeat(39)}` })])).toBeUndefined();
    expect(catalogueProblem([entry({ name: `a${"b".repeat(40)}` })])).toMatch(/its name/);
    expect(catalogueProblem([entry({ name: "" })])).toMatch(/its name/);
    expect(catalogueProblem([entry({ name: "Sample" })])).toMatch(/its name/);
    expect(catalogueProblem([entry({ name: "1sample" })])).toMatch(/its name/);
    expect(catalogueProblem([entry({ name: "sample-tool" })])).toMatch(/its name/);
  });

  test("a name that breaks the rule is named quoted, cut and with its control characters escaped", () => {
    expect(catalogueProblem([entry({ name: "Bad\nName" })])).toMatch(
      /^The tool "Bad\\nName" is not valid: /,
    );
    expect(catalogueProblem([entry({ name: "B".repeat(100) })])).toMatch(
      /^The tool "B{39}…" is not valid: /,
    );
  });

  test("a name is unique", () => {
    expect(catalogueProblem([entry(), entry()])).toBe(
      "The tool sample_tool is not valid: another tool has its name",
    );
  });

  test("a title is 1 to 60 characters", () => {
    expect(catalogueProblem([entry({ title: "🐋".repeat(60) })])).toBeUndefined();
    expect(catalogueProblem([entry({ title: "🐋".repeat(61) })])).toMatch(/its title/);
    expect(catalogueProblem([entry({ title: "" })])).toMatch(/its title/);
  });

  test("a description is 1 to 1,024 characters", () => {
    expect(catalogueProblem([entry({ description: "🐋".repeat(1024) })])).toBeUndefined();
    expect(catalogueProblem([entry({ description: "🐋".repeat(1025) })])).toMatch(
      /its description/,
    );
    expect(catalogueProblem([entry({ description: "" })])).toMatch(/its description/);
  });

  test("an input's JSON Schema is at most 4 KiB", () => {
    expect(encodedBytes(listed(entryWithSchemaBytes(maxSchemaBytes)).inputSchema)).toBe(
      maxSchemaBytes,
    );
    expect(catalogueProblem([entryWithSchemaBytes(maxSchemaBytes)])).toBeUndefined();
    expect(catalogueProblem([entryWithSchemaBytes(maxSchemaBytes + 1)])).toBe(
      "The tool sample_tool is not valid: its input's JSON Schema is over 4096 bytes",
    );
  });

  test("every string of an input has a maximum length and every array a maximum count", () => {
    expect(catalogueProblem([entry({ input: z.object({ text: z.string() }) })])).toBe(
      "The tool sample_tool is not valid: in its input, the string at /properties/text has no maximum length",
    );
    expect(
      catalogueProblem([entry({ input: z.object({ list: z.array(z.string().max(5)) }) })]),
    ).toBe(
      "The tool sample_tool is not valid: in its input, the array at /properties/list has no maximum count",
    );
    expect(
      catalogueProblem([
        entry({ input: z.object({ list: z.array(z.object({ deep: z.string() })).max(3) }) }),
      ]),
    ).toMatch(/the string at \/properties\/list\/items\/properties\/deep has no maximum length/);
    expect(
      catalogueProblem([entry({ input: z.object({ list: z.array(textInput(5)).max(3) }) })]),
    ).toBeUndefined();
  });

  test("an input is an object", () => {
    expect(catalogueProblem([entry({ input: textInput(5) })])).toMatch(
      /its input is not an object/,
    );
  });

  test("the core holds at most 6 tools", () => {
    const core = (count: number) =>
      Array.from({ length: count }, (_, index) => entry({ name: `core_${index}`, core: true }));
    expect(catalogueProblem(core(6))).toBeUndefined();
    expect(catalogueProblem(core(7))).toMatch(/^The catalogue's core has 7 tools, more than 6/);
  });

  test("the core's tools/list answer is at most 8 KiB", () => {
    expect(encodedBytes({ tools: coreListingOfBytes(3, maxCoreListBytes).map(listed) })).toBe(
      maxCoreListBytes,
    );
    expect(catalogueProblem(coreListingOfBytes(3, maxCoreListBytes))).toBeUndefined();
    expect(catalogueProblem(coreListingOfBytes(3, maxCoreListBytes + 1))).toBe(
      "The catalogue's core lists in 8193 bytes, more than 8192",
    );
  });

  test("a catalogue that breaks a rule cannot be built: the start ends with code 1 and the entry's name", () => {
    let thrown: unknown;
    try {
      new Catalogue([entry({ title: "" })]);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ExitError);
    expect(thrown).toMatchObject({
      exitCode: 1,
      message: "The tool sample_tool is not valid: its title is not 1 to 60 characters",
    });
  });

  test("only the tools whose askFirst is false are pre-allowed", () => {
    const catalogue = catalogueOf(testTools());
    expect(catalogue.preAllowed).toContain("show_message");
    expect(catalogue.preAllowed).toContain("find_tools");
    expect(catalogue.preAllowed).not.toContain("test_turn_wait");
  });
});
