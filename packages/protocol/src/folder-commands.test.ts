import { expect, test } from "vite-plus/test";
import { projectChoicesMethods } from "./project-choices.ts";
import { terminalsCreateParamsSchema } from "./terminals.ts";

test("a folder keeps at most twenty distinct names and single lines", () => {
  const valid = (commands: unknown[]) =>
    projectChoicesMethods["projects.setChoices"].params.safeParse({ project: "p", commands })
      .success;
  const commands = Array.from({ length: 20 }, (_, i) => ({ name: String(i), line: "make" }));
  expect(valid(commands)).toBe(true);
  expect(valid([...commands, { name: "extra", line: "make" }])).toBe(false);
  expect(valid([commands[0], commands[0]])).toBe(false);
  for (const line of ["", " ", "make\nclean", "make\r", "\0", "a".repeat(1025)])
    expect(valid([{ name: "Build", line }])).toBe(false);
  expect(valid([{ name: " ", line: "make" }])).toBe(false);
});
test("only a session terminal can run a saved command, never an agent job", () => {
  const params = { cols: 80, rows: 24, command: { name: "Test", line: "make test" } };
  const target = { session: "s" };
  expect(terminalsCreateParamsSchema.safeParse({ ...params, target }).success).toBe(true);
  expect(terminalsCreateParamsSchema.safeParse({ ...params, target, job: "Test" }).success).toBe(
    false,
  );
  expect(
    terminalsCreateParamsSchema.safeParse({ ...params, target: { project: "p" } }).success,
  ).toBe(false);
});
