import { describe, expect, test } from "vite-plus/test";
import {
  agentCommandSchema,
  maxCommandDescriptionLength,
  maxCommandHintLength,
  maxCommandNameLength,
  maxCommands,
  sessionsCommandsResultSchema,
} from "./commands.ts";
import { maxFrameLength } from "./frame.ts";
import { encodeMessage } from "./messages.ts";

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
  test("a name holds no white space and no control character, and does not start with /", () => {
    for (const name of ["a b", "a\tb", "a\nb", "a b", "a b", "a\u0000b", "a\u007fb"]) {
      expect(accepted({ name })).toBe(false);
    }
    expect(accepted({ name: "/review" })).toBe(false);
    expect(accepted({ name: "git:commit/all" })).toBe(true);
    expect(accepted({ name: "überprüfen" })).toBe(true);
  });
});
