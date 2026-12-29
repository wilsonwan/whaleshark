import { describe, expect, test } from "vite-plus/test";
import {
  agentCommandSchema,
  maxCommandDescriptionLength,
  maxCommandHintLength,
  maxCommandNameLength,
  maxCommands,
  sessionsCommandsResultSchema,
  skillsListResultSchema,
  skillsReadParamsSchema,
  skillsReadResultSchema,
} from "./commands.ts";
import { maxFrameLength } from "./frame.ts";
import { encodeMessage } from "./messages.ts";
import { maxMessageLength } from "./sessions.ts";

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

describe("skill instructions", () => {
  test("a failed local lookup can accompany the skills available by name", () => {
    const skills = [command({ skill: true })];
    const reply = { skills, localFailure: "Could not read the local skills. Try again." };
    expect(skillsListResultSchema.parse(reply)).toEqual(reply);
    expect(skillsListResultSchema.parse({ skills })).toEqual({ skills });
  });

  test("a list can offer a local skill without exposing its file or changing older entries", () => {
    const local = command({ skill: true, canInsertText: true });
    const other = command({ name: "other", skill: true });
    expect(
      skillsListResultSchema.parse({ skills: [{ ...local, path: "/file", text: "body" }, other] }),
    ).toEqual({ skills: [local, other] });
    expect(
      agentCommandSchema.parse(command({ canInsertText: "yes" })).canInsertText,
    ).toBeUndefined();
  });

  test("a read takes an exact command name and one target, never a path", () => {
    const params = { agent: "pi", target: { project: "p" }, name: "skill:notes" };
    expect(skillsReadParamsSchema.parse(params)).toEqual(params);
    for (const change of [
      { agent: "two words" },
      { name: "/notes" },
      { name: "two words" },
      { target: { session: "s", project: "p" } },
      { path: "SKILL.md" },
    ]) {
      expect(skillsReadParamsSchema.safeParse({ ...params, ...change }).success).toBe(false);
    }
  });

  test("the text must fit a message by itself", () => {
    const text = "🐋".repeat(maxMessageLength);
    expect(skillsReadResultSchema.parse({ text })).toEqual({ text });
    for (const unusable of ["", " \n\t", text + "x"]) {
      expect(skillsReadResultSchema.safeParse({ text: unusable }).success).toBe(false);
    }
  });
});
