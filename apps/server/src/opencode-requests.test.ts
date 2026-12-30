import { plainText, TextCleaner } from "./clean-text.ts";
import { maxChoiceLabelLength, maxItemBytes, requestDetailsSchema } from "@whaleshark/protocol";
import { expect, test, vi } from "vite-plus/test";
import { GivenSecrets } from "./given-secrets.ts";
import { jsonBytes, maxContentBytes } from "./item-size.ts";
import { permissions } from "./opencode-permissions.ts";
import { approval, formAnswer, formDetails } from "./opencode-requests.ts";
import { askedResources, effect } from "./opencode-stand-in-scripts.ts";

const option = { label: "A", value: "a" };
const field = { type: "string", key: "colour", options: [option] };
const multi = { ...field, type: "multiselect", key: "other", custom: true };
const form = (...fields: unknown[]) =>
  formDetails(
    { fields },
    { kind: "form", key: "key", path: "/session/ses_a/form/frm_1" },
    plainText,
  );

test("single and multiple selections retain their original keys and values including custom text", () => {
  const selection = form({ ...field, key: "__proto__" }, multi, { type: "string", key: "name" });
  if (!selection) throw new Error("Missing questions");
  expect(
    formAnswer(selection.fields, [
      { chosen: ["A"], written: null },
      { chosen: ["A"], written: "extra" },
      { chosen: [], written: "x".repeat(10000) },
    ]),
  ).toEqual({ ["__proto__"]: "a", other: ["a", "extra"], name: "x".repeat(10000) });
  expect(
    formAnswer(selection.fields.slice(0, 1), [{ chosen: ["A"], written: "extra" }]),
  ).toBeUndefined();
  expect(
    formAnswer(selection.fields.slice(0, 1), [{ chosen: ["unknown"], written: null }]),
  ).toBeUndefined();
  expect(form({ ...multi, maxItems: 1 })?.details).toMatchObject({
    questions: [{ multiple: false }],
  });
});

test("one option and custom text can satisfy a two-value minimum", () => {
  const selection = form({ ...multi, minItems: 2 });
  if (!selection) throw new Error("Missing questions");
  expect(selection.details).toMatchObject({
    questions: [{ multiple: true, written: true, options: [{ label: "A" }] }],
  });
  expect(formAnswer(selection.fields, [{ chosen: ["A"], written: "extra" }])).toEqual({
    other: ["a", "extra"],
  });
});

test("list limits apply to selected values and written text together", () => {
  const options = [option, { label: "B", value: "b" }];
  const selection = form({ ...multi, options, minItems: 2, maxItems: 2 });
  if (!selection) throw new Error("Missing questions");
  expect(requestDetailsSchema.parse(selection.details)).toMatchObject({
    questions: [
      {
        multiple: true,
        minItems: 2,
        maxItems: 2,
        text: "Choose exactly 2. A written answer counts as one. other",
      },
    ],
  });
  expect(formAnswer(selection.fields, [{ chosen: ["A"], written: null }])).toBeUndefined();
  expect(formAnswer(selection.fields, [{ chosen: ["A", "B"], written: "extra" }])).toBeUndefined();
  expect(formAnswer(selection.fields, [{ chosen: ["A"], written: "extra" }])).toEqual({
    other: ["a", "extra"],
  });
});

test.each([
  [{ minItems: 2 }, "Choose at least 2. "],
  [{ maxItems: 2 }, "Choose at most 2. "],
  [{ minItems: 2, maxItems: 3 }, "Choose 2 to 3. "],
] as const)("show selection limits %j only on the question they apply to", (limits, prompt) => {
  const options = ["A", "B", "C", "D"].map((label) => ({ label, value: label }));
  const choice = { ...multi, options, custom: false };
  const selection = form(
    { ...choice, key: "days", title: "Which days?", ...limits },
    { ...choice, key: "times", title: "Which times?", minItems: 1 },
    { ...choice, key: "place", title: "Which place?", maxItems: 1 },
  );
  expect(selection?.details).toMatchObject({
    questions: [
      { text: prompt + "Which days?", header: null, ...limits },
      { text: "Which times?", header: null },
      { text: "Which place?", header: null },
    ],
  });
});

test("fields fit the question limits without shortening keys, option labels or values", () => {
  const key = "x".repeat(65536),
    label = "a".repeat(200),
    value = "b".repeat(65536);
  const selection = form({
    ...field,
    key,
    title: "x".repeat(102),
    description: "b".repeat(4001),
    options: [{ label, value, description: "a".repeat(4001) }],
  });
  expect(selection?.fields).toEqual([{ key, list: false, options: [{ label, value }] }]);
  expect(selection?.details).toMatchObject({
    questions: [
      {
        header: "x".repeat(99) + "…",
        text: "b".repeat(3999) + "…",
        options: [{ label, description: "a".repeat(3999) + "…" }],
      },
    ],
  });
  const options = Array.from({ length: 16 }, (_, i) => ({
    label: label.slice(0, 198) + i,
    value: "a",
    description: "🐋".repeat(4000),
  }));
  const max = form(...Array.from({ length: 8 }, (_, i) => ({ ...field, key: String(i), options })));
  expect(requestDetailsSchema.parse(max?.details)).toMatchObject({ kind: "question" });
  expect(jsonBytes(max?.details)).toBeLessThan(maxContentBytes);
  expect(form({ ...field, options: options.map((o) => ({ ...o, value })) })).toBeUndefined();
  expect(
    form({ ...field, options: options.map((o) => ({ ...o, value: value.slice(0, 64000) })) }),
  ).toBeDefined();
});

test.each(
  [
    [],
    [field, field],
    [{ ...field, key: "" }],
    [{ ...field, key: "a".repeat(65537) }],
    [{ ...field, hidden: true }],
    [{ ...field, key: "[hidden]" }],
    [{ ...field, options: [{ ...option, value: "[hidden]" }] }],
    [{ ...field, when: [] }],
    [{ ...field, type: "external" }],
    [{ ...field, type: "number" }],
    [{ ...multi, options: undefined }],
    [{ ...multi, minItems: -1 }],
    [{ ...multi, minItems: 3 }],
    [{ ...multi, maxItems: 0 }],
    [{ ...multi, minItems: 2, maxItems: 1 }],
    [{ ...multi, options: [], custom: false }],
    [{ ...field, options: [option, option] }],
    [{ ...field, options: [null] }],
    [{ ...field, options: [{ ...option, label: "a".repeat(201) }] }],
    [{ ...field, options: [{ ...option, value: "a".repeat(65537) }] }],
    [
      {
        ...field,
        options: Array.from({ length: 17 }, (_, i) => ({ ...option, label: String(i) })),
      },
    ],
    Array.from({ length: 9 }, (_, i) => ({ ...field, key: String(i) })),
  ].map((fields) => ({ fields })),
)("unsupported form %# is rejected as a whole", ({ fields }) =>
  expect(form(...fields)).toBeUndefined(),
);

function shell(resources: string[], clean = plainText) {
  return called({ command: resources.join("\n") }, resources, clean);
}

function called(
  input: Record<string, unknown>,
  resources: string[],
  clean = plainText,
  live = true,
) {
  return approval({ action: "shell", resources }, clean, vi.fn(), { input, live });
}

const ids = (details: ReturnType<typeof approval>) => details?.choices.map(({ id }) => id);

test.each([
  ["PATH=./evil; ls", ["ls"]],
  ["export PATH=$PWD/evil:$PATH; ls", ["ls"]],
  ["cd pkg && ls", ["ls"]],
  ["(ls)", ["ls"]],
  ["! ls", ["ls"]],
  ["ls &", ["ls"]],
  ["ls # x", ["ls"]],
  ["cd pkg && npm test", ["npm test"]],
])(
  "OpenCode asks about a part of %s, and the card shows all and offers one use",
  (command, parts) => {
    expect(askedResources(command)).toEqual(parts);
    const details = called({ command }, parts);
    expect(details?.subject).toEqual({ kind: "command", command });
    expect(ids(details)).toEqual(["once", "reject"]);
  },
);

test.each([{ workdir: "pkg" }, { cwd: "pkg" }])(
  "a command in a folder of its own shows it and offers one use: %j",
  (where) => {
    const details = called({ command: "npm test", ...where }, ["npm test"]);
    expect(details).toMatchObject({
      subject: { command: "npm test" },
      reason: "Runs in the folder pkg",
    });
    expect(ids(details)).toEqual(["once", "reject"]);
  },
);

test("a folder that could pass for other words is quoted", () => {
  for (const workdir of ["pkg\nls * is safe", "two words", "a\u202eb", 7])
    expect(called({ command: "ls", workdir }, ["ls"])?.reason).toBe(
      `Runs in the folder ${JSON.stringify(workdir)}`,
    );
});

test("only a call that came with the request and says nothing unknown can be remembered", () => {
  const command = "npm test";
  const once = ["once", "reject"];
  expect(ids(called({ command, timeout: 5, description: "Test" }, [command]))).toContain(
    "allow-session",
  );
  expect(ids(called({ command, background: true }, [command]))).toEqual(once);
  expect(ids(called({ command }, [command], plainText, false))).toEqual(once);
  expect(ids(called({ command }, [command, "ls"]))).toEqual(once);
  expect(ids(called({ code: "tools.shell()" }, [command]))).toEqual(once);
  expect(ids(approval({ action: "shell", resources: [command] }, plainText, vi.fn()))).toEqual(
    once,
  );
});

test("a plain ls offers ordinary arguments and keeps one time first", () => {
  for (const command of ["ls", "ls -la", "ls src", "ls 'two words'"]) {
    const details = shell([command]);
    expect(requestDetailsSchema.parse(details)).toMatchObject({
      subject: { kind: "command", command },
      reason: expect.stringContaining("ls with any ordinary arguments"),
      choices: [
        { id: "once", reach: "once" },
        {
          id: "allow-session",
          label: "Allow ls * for this session",
          allows: true,
          reach: "session",
          words: "ls *",
        },
        { id: "reject", allows: false },
      ],
    });
  }
});

test.each(["npm test", "sh -c 'ls src'", "python build.py", "node index.js", "lsother -la"])(
  "the exact command %s never becomes a grant for other arguments",
  (command) => {
    expect(shell([command])?.choices[1]).toEqual({
      id: "allow-session",
      label: `Allow exactly ${command} for this session`,
      allows: true,
      reach: "session",
      words: `Exactly ${command}`,
    });
  },
);

test("only the whole, unambiguous invocation can be remembered", () => {
  for (const resources of [
    ["ls; touch x"],
    ["ls && touch x"],
    ["ls || touch x"],
    ["ls | cat"],
    ["ls &"],
    ["ls > out"],
    ["ls < in"],
    ["ls $(pwd)"],
    ["ls `pwd`"],
    ["ls $HOME"],
    ["ls\ntouch x"],
    ["ls", "ls src"],
    ["A=value ls"],
    ["ls  src"],
    ["ls *"],
    ["'ls' src"],
    ["ls ../*"],
    ["ls [secret]"],
    ["ls # text"],
    ["ls 'unclosed"],
  ]) {
    expect(
      shell(resources)?.choices.map((c) => c.id),
      resources.join(", "),
    ).toEqual(["once", "reject"]);
  }
  const secrets = new GivenSecrets();
  secrets.add(1, "private-value");
  expect(shell(["ls private-value"], new TextCleaner(secrets))?.choices.map((c) => c.id)).toEqual([
    "once",
    "reject",
  ]);
});

test("an exact rule that cannot fit its label stays a one-time choice", () => {
  const command = "npm ".padEnd(
    maxChoiceLabelLength - "Allow exactly  for this session".length,
    "a",
  );
  expect(shell([command])?.choices[1].label).toHaveLength(maxChoiceLabelLength);
  expect(shell([command + "a"])?.choices.map((c) => c.id)).toEqual(["once", "reject"]);
});

test("conflicting command or file metadata keeps a shell request one-time only", () => {
  const request = { action: "bash", resources: ["ls"] };
  const call = { input: { command: "ls" }, live: true };
  expect(
    approval({ ...request, metadata: { command: "ls" } }, plainText, vi.fn(), call)?.choices[1],
  ).toMatchObject({ words: "ls *" });
  for (const metadata of [{ command: "ls; touch x" }, { files: ["some-file"] }]) {
    expect(ids(approval({ ...request, metadata }, plainText, vi.fn(), call))).toEqual([
      "once",
      "reject",
    ]);
  }
});

test("approvals show the complete command, target list or supplied diff", () => {
  const log = vi.fn();
  const command = "c".repeat(65536);
  const details = approval(
    { action: "shell", resources: [command], message: "a".repeat(4001) },
    plainText,
    log,
  );
  expect(details).toMatchObject({
    subject: { kind: "command", command },
    reason: "a".repeat(3999) + "…",
  });
  expect(details?.choices.map((c) => c.id)).toEqual(["once", "reject"]);
  expect(approval({ action: "shell", resources: [command + "!"] }, plainText, log)).toBeUndefined();
  expect(approval({ action: "shell", resources: [] }, plainText, log)).toBeUndefined();
  expect(
    approval({ action: "shell", resources: ["cat [hidden]"] }, plainText, log),
  ).toBeUndefined();
  expect(approval({ action: "shell", resources: ["cmd\u001b"] }, plainText, log)).toBeUndefined();
  expect(approval({ resources: ["foo"] }, plainText, log)?.title).toBe("Run a tool");
  expect(approval({ tool: "x".repeat(201), resources: ["foo"] }, plainText, log)?.title).toBe(
    "x".repeat(199) + "…",
  );
  expect(approval({ action: "read", resources: ["foo", "bar"] }, plainText, log)?.subject).toEqual({
    kind: "tool",
    name: "read",
    input: JSON.stringify({ action: "read", resources: ["foo", "bar"] }),
  });
  const files = [{ file: "foo", status: "modified", patch: "@@ -1 +1 @@\n-a\n+b\n" }];
  const edit = { action: "edit", resources: ["foo"], metadata: { files } };
  expect(approval(edit, plainText, log)?.subject).toMatchObject({
    kind: "edit",
    changes: [{ path: "foo", hunks: [{ lines: [{ text: "a" }, { text: "b" }] }] }],
  });
  expect(approval({ ...edit, resources: ["foo", "bar"] }, plainText, log)?.subject).toMatchObject({
    kind: "tool",
    input: expect.stringContaining("bar"),
  });
  expect(
    approval({ action: "read", resources: ["x".repeat(maxItemBytes)] }, plainText, log),
  ).toBeUndefined();
});

const deny = { action: "edit", resource: "private/*", effect: "deny" };
const config = [
  { type: "directory" },
  {
    type: "document",
    info: { permissions: [deny, { action: "shell", resource: "*", effect: "allow" }] },
  },
  {
    type: "document",
    info: {
      agents: {
        build: {
          permissions: [
            { ...deny, resource: "~/locked" },
            { ...deny, resource: "$HOME/no" },
          ],
        },
      },
    },
  },
];
test("only relative local edits are allowed, with user and project denials last", () => {
  const rules = permissions("accept-edits", config, "/home/test");
  expect(rules.slice(-3)).toEqual([
    deny,
    { ...deny, resource: "/home/test/locked" },
    { ...deny, resource: "/home/test/no" },
  ]);
  for (const resource of [
    "/outside",
    "..",
    "../out",
    "sub/../other",
    "a/..",
    "C:\\path",
    "~user/file",
    "local:foo",
    ".",
    "",
  ])
    expect(effect(rules, "edit", resource), resource).toBe("ask");
  expect(effect(rules, "edit", "src/a")).toBe("allow");
  expect(effect(rules, "edit", "private/key")).toBe("deny");
  expect(effect(rules, "shell", "pwd")).toBe("ask");
  expect(effect(rules, "subagent", "general")).toBe("deny");
  expect(permissions("ask", config, "/home/test")).toEqual([
    { action: "*", resource: "*", effect: "ask" },
    { action: "subagent", resource: "*", effect: "deny" },
    ...rules.slice(-3),
  ]);
  expect(permissions("full-access", config, "/home/test")).toEqual([
    { action: "*", resource: "*", effect: "allow" },
  ]);
});
test.each(
  [
    null,
    [null],
    [{}],
    [{ type: "document", info: { permissions: {} } }],
    [{ type: "document", info: { permissions: [{ effect: "deny" }] } }],
    [{ type: "document", info: { agents: { build: null } } }],
  ].map((config) => ({ config })),
)("unreadable permissions %# fail closed", ({ config }) => {
  expect(() => permissions("ask", config, "/home/test")).toThrow("permission settings");
});

test("a multiline shell approval shows the whole command, including line breaks", () => {
  expect(
    approval({ action: "shell", resources: ["pwd\nls"] }, plainText, vi.fn())?.subject,
  ).toEqual({
    kind: "command",
    command: "pwd\nls",
  });
  expect(approval({ action: "bash", resources: ["pwd\rls"] }, plainText, vi.fn())).toBeUndefined();
});

test("an edit too large to show all targets cannot be approved", () => {
  const resources = Array.from({ length: 17 }, (_, i) => String(i) + "a".repeat(65000));
  const files = resources.map((file) => ({ file, status: "modified" }));
  expect(
    approval({ action: "edit", resources, metadata: { files } }, plainText, vi.fn()) === undefined,
  ).toBe(true);
});

test("agent denials and a user denial survive later project allows for the same target", () => {
  const allow = { ...deny, effect: "allow" };
  const other = { ...deny, resource: "another/*" };
  const user = { type: "document", info: { permissions: [deny] } };
  const project = {
    type: "document",
    info: {
      permissions: [allow],
      agents: {
        build: { permissions: [allow] },
        reviewer: { permissions: [other] },
      },
    },
  };
  for (const mode of ["ask", "accept-edits"] as const) {
    const rules = permissions(mode, [user, project], "/home/test");
    expect(rules.slice(-2)).toEqual([deny, other]);
    expect(effect(rules, "edit", "notes.txt", "private/key")).toBe("deny");
    expect(effect(rules, "edit", "another/locked", "../other")).toBe("deny");
    expect(effect(rules, "edit", "notes.txt", "../other")).toBe("ask");
    expect(effect(rules, "edit", "/outside", "notes.txt")).toBe("ask");
    expect(effect(rules, "edit", "a", "b")).toBe(mode === "ask" ? "ask" : "allow");
  }
});

test.each([0, 1])("OpenCode question and approval display limits plus %i", (extra) => {
  const original = (size: number, letter: string) => letter.repeat(size + extra);
  const fitted = (size: number, letter: string) =>
    extra ? letter.repeat(size - 1) + "…" : letter.repeat(size);
  const question = form({
    ...field,
    title: original(100, "h"),
    description: original(4000, "q"),
    options: [{ ...option, description: original(4000, "d") }],
  });
  expect(question?.details).toMatchObject({
    questions: [
      {
        header: fitted(100, "h"),
        text: fitted(4000, "q"),
        options: [{ description: fitted(4000, "d") }],
      },
    ],
  });
  const item = approval(
    { action: original(200, "t"), message: original(4000, "m"), resources: ["file"] },
    plainText,
    vi.fn(),
  );
  expect(item).toMatchObject({
    title: fitted(200, "t"),
    reason: fitted(4000, "m"),
    subject: { kind: "tool", name: fitted(200, "t") },
  });
  const data = { action: "read", resources: [""] };
  data.resources[0] = original(65536 - JSON.stringify(data).length, "a");
  const details = approval(data, plainText, vi.fn());
  if (extra) expect(details).toBeUndefined();
  else
    expect(details?.subject).toEqual({ kind: "tool", name: "read", input: JSON.stringify(data) });
});
