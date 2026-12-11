import { describe, expect, test } from "vite-plus/test";
import {
  agentCommandSchema,
  maxCommandDescriptionLength,
  maxCommandHintLength,
  maxCommandNameLength,
  maxCommands,
  sessionsCommandsParamsSchema,
  sessionsCommandsResultSchema,
} from "./commands.ts";
import { methodExamples } from "./examples.ts";
import { maxFrameLength } from "./frame.ts";
import { encodeMessage } from "./messages.ts";
import { methods } from "./methods.ts";

const session = "8e2d4c6a-1f3b-4a5c-9d7e-0b1c2d3e4f5a";
const command = (fields: Record<string, unknown> = {}) => ({
  name: "review",
  description: "Review the last change",
  hint: "<path>",
  ...fields,
});
const accepted = (fields: Record<string, unknown>) =>
  agentCommandSchema.safeParse(command(fields)).success;
const listed = (commands: unknown[]) =>
  sessionsCommandsResultSchema.safeParse({ commands, known: true }).success;

describe("sessions.commands", () => {
  test("is in the method table with these schemas", () => {
    expect(methods["sessions.commands"]).toEqual({
      params: sessionsCommandsParamsSchema,
      result: sessionsCommandsResultSchema,
    });
  });

  test("every example parses, and the examples hold a list and none known", () => {
    for (const example of methodExamples["sessions.commands"].params) {
      expect(sessionsCommandsParamsSchema.parse(example)).toEqual(example);
    }
    const results = methodExamples["sessions.commands"].result.map((example) =>
      sessionsCommandsResultSchema.parse(example),
    );
    expect(results).toEqual(methodExamples["sessions.commands"].result);
    expect(results.some((result) => result.known && result.commands.length > 0)).toBe(true);
    expect(results.some((result) => !result.known && result.commands.length === 0)).toBe(true);
    const commands = results.flatMap((result) => result.commands);
    expect(commands.some((found) => found.description === null)).toBe(true);
    expect(commands.some((found) => found.hint === null)).toBe(true);
  });

  test("takes a session's id", () => {
    expect(sessionsCommandsParamsSchema.safeParse({ session }).success).toBe(true);
    expect(sessionsCommandsParamsSchema.safeParse({}).success).toBe(false);
  });

  test("a list holds at most 500 commands", () => {
    const commands = (count: number) =>
      Array.from({ length: count }, (_, index) => command({ name: `c${index}` }));
    expect(listed(commands(maxCommands))).toBe(true);
    expect(listed(commands(maxCommands + 1))).toBe(false);
    expect(maxCommands).toBe(500);
  });

  test("the largest result fits in one frame", () => {
    const largest = Array.from({ length: maxCommands }, (_, index) => ({
      name: `${index}`.padStart(maxCommandNameLength, "\u{1F600}"),
      description: "\u0001".repeat(maxCommandDescriptionLength),
      hint: "\u{1F600}".repeat(maxCommandHintLength),
    }));
    expect(listed(largest)).toBe(true);
    const reply = encodeMessage({
      type: "reply",
      id: 1,
      result: { commands: largest, known: true },
    });
    expect(reply.length).toBeLessThanOrEqual(maxFrameLength + 4);
  });
});

describe("a command", () => {
  test("a name is 1 to 100 characters, counted as code points", () => {
    expect(accepted({ name: "" })).toBe(false);
    expect(accepted({ name: "a".repeat(maxCommandNameLength) })).toBe(true);
    expect(accepted({ name: "a".repeat(maxCommandNameLength + 1) })).toBe(false);
    expect(accepted({ name: "\u{1F600}".repeat(maxCommandNameLength) })).toBe(true);
    expect(accepted({ name: "\u{1F600}".repeat(maxCommandNameLength + 1) })).toBe(false);
    expect(maxCommandNameLength).toBe(100);
  });

  test("a name holds no white space and no control character, and does not start with /", () => {
    for (const name of ["a b", "a\tb", "a\nb", "a b", "a b", "a\u0000b", "a\u007fb"]) {
      expect(accepted({ name })).toBe(false);
    }
    expect(accepted({ name: "/review" })).toBe(false);
    expect(accepted({ name: "git:commit/all" })).toBe(true);
    expect(accepted({ name: "überprüfen" })).toBe(true);
  });

  test("a description is null or 1 to 1,000 characters", () => {
    expect(accepted({ description: null })).toBe(true);
    expect(accepted({ description: "" })).toBe(false);
    expect(accepted({ description: "é".repeat(maxCommandDescriptionLength) })).toBe(true);
    expect(accepted({ description: "é".repeat(maxCommandDescriptionLength + 1) })).toBe(false);
    expect(accepted({ description: undefined })).toBe(false);
    expect(maxCommandDescriptionLength).toBe(1000);
  });

  test("a hint is null or 1 to 200 characters", () => {
    expect(accepted({ hint: null })).toBe(true);
    expect(accepted({ hint: "" })).toBe(false);
    expect(accepted({ hint: "<".repeat(maxCommandHintLength) })).toBe(true);
    expect(accepted({ hint: "<".repeat(maxCommandHintLength + 1) })).toBe(false);
    expect(maxCommandHintLength).toBe(200);
  });
});
