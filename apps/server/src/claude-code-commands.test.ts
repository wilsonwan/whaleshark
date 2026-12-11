import {
  agentCommandSchema,
  maxCommandDescriptionLength,
  maxCommandHintLength,
  maxCommandNameLength,
  maxCommands,
} from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import { claudeCodeCommand, claudeCodeCommands, terminalCommands } from "./claude-code-commands.ts";
import { cutString } from "./item-size.ts";

describe("claudeCodeCommand", () => {
  test("its name, description and argument hint, each null when empty", () => {
    expect(
      claudeCodeCommand({
        name: "compact",
        description: "Clear the conversation but keep a summary",
        argumentHint: "<instructions>",
        aliases: ["c"],
        builtin: true,
      }),
    ).toEqual({
      name: "compact",
      description: "Clear the conversation but keep a summary",
      hint: "<instructions>",
    });
    expect(claudeCodeCommand({ name: "review", description: "", argumentHint: "" })).toEqual({
      name: "review",
      description: null,
      hint: null,
    });
  });

  test("a long description and hint are cut to the protocol's lengths, and the result matches its schema", () => {
    const command = claudeCodeCommand({
      name: "long",
      description: "d".repeat(maxCommandDescriptionLength + 50),
      argumentHint: "h".repeat(maxCommandHintLength + 50),
    });
    expect(command).toEqual({
      name: "long",
      description: cutString(
        "d".repeat(maxCommandDescriptionLength + 50),
        maxCommandDescriptionLength,
      ),
      hint: cutString("h".repeat(maxCommandHintLength + 50), maxCommandHintLength),
    });
    expect(agentCommandSchema.safeParse(command).success).toBe(true);
  });

  test(`a name of more than ${maxCommandNameLength} characters is dropped, not cut, and one of exactly that many is kept`, () => {
    expect(claudeCodeCommand({ name: "n".repeat(maxCommandNameLength + 1) })).toBeUndefined();
    expect(claudeCodeCommand({ name: "é".repeat(maxCommandNameLength) })?.name).toBe(
      "é".repeat(maxCommandNameLength),
    );
  });

  test.each([null, "compact", 3, { description: "no name" }, { name: 7 }])(
    "%j is not a command",
    (value) => {
      expect(claudeCodeCommand(value)).toBeUndefined();
    },
  );
});

describe("claudeCodeCommands", () => {
  test("commands bound to the terminal are left out, and the order is kept", () => {
    const list = [
      { name: "compact", description: "Compact", argumentHint: "" },
      { name: "statusline", description: "Status line", argumentHint: "" },
      { name: "review", description: "Review", argumentHint: "" },
    ];
    expect(
      claudeCodeCommands(list, terminalCommands(["statusline", 4])).map((c) => c.name),
    ).toEqual(["compact", "review"]);
  });

  test(`at most ${maxCommands} rows are read`, () => {
    const list = Array.from({ length: maxCommands + 10 }, (_, index) => ({ name: `c${index}` }));
    const commands = claudeCodeCommands(list, new Set());
    expect(commands).toHaveLength(maxCommands);
    expect(commands.at(-1)?.name).toBe(`c${maxCommands - 1}`);
  });

  test(`at most ${maxCommands} terminal names are read, and anything but a list gives none`, () => {
    const names = Array.from({ length: maxCommands + 1 }, (_, index) => `t${index}`);
    expect(terminalCommands(names).size).toBe(maxCommands);
    expect(terminalCommands(names).has(`t${maxCommands}`)).toBe(false);
    expect(terminalCommands("statusline").size).toBe(0);
  });
});
