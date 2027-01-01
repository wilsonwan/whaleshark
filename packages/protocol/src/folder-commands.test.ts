import { expect, test } from "vite-plus/test";
import { entityKinds } from "./directory.ts";
import { readCommandPage } from "./folder-commands.ts";
import { projectChoicesMethods, repositoryFileSchema } from "./project-choices.ts";
import { terminalsCreateParamsSchema } from "./terminals.ts";

const takesPage = (page: unknown) =>
  projectChoicesMethods["projects.setChoices"].params.safeParse({
    project: "p",
    commands: [{ name: "Dev", line: "make dev", page }],
  }).success;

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

test.each([
  ["5173", "http://localhost:5173/"],
  [" 5173 ", "http://localhost:5173/"],
  ["localhost:5173", "http://localhost:5173/"],
  ["localhost:3000/admin", "http://localhost:3000/admin"],
  ["localhost:3000?tab=1#top", "http://localhost:3000/?tab=1#top"],
  ["0.0.0.0:8000", "http://localhost:8000/"],
  ["http://0.0.0.0:8000/a", "http://localhost:8000/a"],
  ["127.0.0.1:8080/x", "http://127.0.0.1:8080/x"],
  ["[::1]:8080", "http://[::1]:8080/"],
  ["HTTPS://LocalHost:8443/Shop", "https://localhost:8443/Shop"],
  ["localhost", "http://localhost/"],
  ["localhost:3000/café", "http://localhost:3000/caf%C3%A9"],
])("%s is the page %s, which a server takes", (typed, page) => {
  expect(readCommandPage(typed)).toBe(page);
  expect(readCommandPage(page)).toBe(page);
  expect(takesPage(page)).toBe(true);
});

test.each([
  "",
  "0",
  "65536",
  "555555",
  "dev",
  "example.com",
  "localhost.example.com:80",
  "192.168.1.4:5173",
  "127.1:5173",
  "[::]:5173",
  "ftp://localhost:21",
  "file:///etc/hosts",
  "javascript:alert(1)",
  "http://me@localhost:5173",
  "http://me:secret@localhost:5173",
  "http://localhost:5173@example.com/",
  "http://localhost:5173/a b",
  "http://localhost:5173/a\tb",
  "http://localhost:5173/a\0",
  "http://localhost:5173\\@example.com",
  "http://localhost:5173/" + "a".repeat(2048),
])("%j is no page", (typed) => {
  expect(readCommandPage(typed)).toBeUndefined();
  expect(takesPage(typed)).toBe(false);
});

test("a server takes a page only as a full address, null or left out", () => {
  expect(takesPage(null)).toBe(true);
  expect(takesPage(undefined)).toBe(true);
  for (const page of ["5173", "localhost:5173", "http://0.0.0.0:5173/", "http://localhost/é", 5173])
    expect(takesPage(page)).toBe(false);
});

test("a page that cannot be read leaves the command, the list and the project", () => {
  const read = (page: unknown) =>
    entityKinds.project.data.parse({
      name: "shop",
      path: "/code/shop",
      commands: [
        { name: "Dev", line: "make dev", page },
        { name: "Docs", line: "make docs", page: "http://localhost:4000/" },
      ],
    });
  const docs = { name: "Docs", line: "make docs", page: "http://localhost:4000/" };
  for (const page of ["http://example.com/", "x".repeat(3000), 7, null, {}, undefined])
    expect(read(page)).toEqual({
      name: "shop",
      path: "/code/shop",
      commands: [{ name: "Dev", line: "make dev" }, docs],
    });
});

test("a terminal starts without the page of its command", () => {
  const command = { name: "Dev", line: "make dev", page: "http://localhost:5173/" };
  const params = { target: { session: "s" }, cols: 80, rows: 24, command };
  expect(terminalsCreateParamsSchema.parse(params).command).toStrictEqual({
    name: "Dev",
    line: "make dev",
  });
});

test("only one command can run at worktree creation in either list", () => {
  const first = { name: "Install", line: "make install", setup: true, waitForSetup: true };
  const second = { name: "Build", line: "make build", setup: true };
  const params = projectChoicesMethods["projects.setChoices"].params;
  const project = "tools";
  const commands = [first, { ...second, setup: false, waitForSetup: false }];
  for (const setup of [false, undefined]) {
    expect(params.safeParse({ project, commands: [{ ...first, setup }] }).success).toBe(false);
  }
  expect(params.parse({ project, commands, expectedCommands: commands })).toEqual({
    project,
    commands,
    expectedCommands: commands,
  });
  expect(params.safeParse({ project, commands: [first, second] }).success).toBe(false);
  expect(params.safeParse({ project, commands, expectedCommands: [first, second] }).success).toBe(
    false,
  );
  expect(params.safeParse({ project, commands: [{ ...first, setup: "false" }] }).success).toBe(
    false,
  );
  expect(
    terminalsCreateParamsSchema.parse({
      target: { session: "s" },
      cols: 80,
      rows: 24,
      command: first,
    }).command,
  ).toEqual({ name: first.name, line: first.line });
});

test("repository defaults ignore additions but validate the whole recognized file", () => {
  const command = { name: "Dev", line: " run ", page: "http://localhost:3111/" };
  expect(repositoryFileSchema.parse({ extra: 1, commands: [{ ...command, extra: true }] })).toEqual(
    { commands: [command] },
  );
  expect(repositoryFileSchema.parse({ icon: "", worktreeByDefault: false }).commands).toEqual([]);
  const twenty = Array.from({ length: 20 }, (_, i) => ({ ...command, name: String(i) }));
  expect(repositoryFileSchema.safeParse({ commands: twenty }).success).toBe(true);
  for (const file of [
    null,
    [],
    { worktreeByDefault: 0 },
    { icon: "../logo.png" },
    { commands: [...twenty, command] },
    { commands: [command, command] },
    {
      commands: [
        { ...command, setup: true },
        { ...command, name: "B", setup: true },
      ],
    },
  ])
    expect(repositoryFileSchema.safeParse(file).success).toBe(false);
  const review = projectChoicesMethods["projects.reviewRepositoryCommand"].params;
  const request = { project: "a", command, allow: false };
  expect(review.parse(request)).toEqual(request);
  expect(review.safeParse({ ...request, allow: undefined }).success).toBe(false);
  for (const change of [
    { page: "https://example.org/" },
    { page: "http://localhost/" + "x".repeat(2048) },
    { waitForSetup: true },
    { name: "x".repeat(33) },
    { line: "x".repeat(1025) },
    { line: "run\nnext" },
  ]) {
    const invalid = { ...command, ...change };
    expect(repositoryFileSchema.safeParse({ commands: [invalid] }).success).toBe(false);
    expect(review.safeParse({ ...request, command: invalid }).success).toBe(false);
  }
});

test("cleanup has a single approval independent of setup in saved and expected commands", () => {
  const params = projectChoicesMethods["projects.setChoices"].params;
  const both = { name: "Build", line: "make", setup: true, waitForSetup: true, cleanup: true };
  const other = { name: "Stop", line: "make stop", cleanup: true };
  const choices = { project: "tools", commands: [both, { ...other, cleanup: false }] };
  expect(params.parse(choices)).toEqual(choices);
  for (const field of ["commands", "expectedCommands"]) {
    expect(params.safeParse({ ...choices, [field]: [both, other] }).success).toBe(false);
    expect(params.safeParse({ ...choices, [field]: [{ ...both, cleanup: "true" }] }).success).toBe(
      false,
    );
  }
  expect(
    terminalsCreateParamsSchema.parse({
      target: { session: "s" },
      cols: 80,
      rows: 24,
      command: both,
    }).command,
  ).toEqual({ name: "Build", line: "make" });
});
