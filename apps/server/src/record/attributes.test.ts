import { DatabaseSync } from "node:sqlite";
import { methods } from "@whaleshark/protocol";
import { expect, test } from "vite-plus/test";
import { agents } from "../agents.ts";
import { runMigrations } from "../migrate.ts";
import { migrations } from "../migrations.ts";
import { agentNames, attributes, checkAttributes, type AttributeName } from "./attributes.ts";
import { commandKind } from "./commands.ts";
import { isPublicModel, ModelNumbers, otherModel } from "./models.ts";

const secrets = [
  "sk-zebrafish-4f9a1c7e",
  "/home/ada/zebrafish",
  "Fix the login of zebrafish",
  "zebrafish@example.com",
  "zebrafish-7b",
  "gpt-zebrafish",
  "10.0.0.12",
  "1.2.3-zebrafish",
  "hunter2",
  "",
  "constructor",
];

test("no attribute lets a text through, whatever its caller's types say", () => {
  const numbers = new ModelNumbers();
  const names = Object.keys(attributes) as AttributeName[];
  const isVersion = (name: AttributeName) => attributes[name].type === "version";
  for (const secret of secrets)
    for (const name of names) {
      if (secret === "10.0.0.12" && isVersion(name)) continue;
      const kept = checkAttributes({ [name]: secret }, (model) => numbers.name(model))[name];
      expect(
        kept === undefined ||
          kept === "other" ||
          kept === "_OTHER" ||
          otherModel.test(String(kept)),
        `${name} kept ${JSON.stringify(kept)}`,
      ).toBe(true);
      expect(checkAttributes({ [name]: [secret] }, String)[name] ?? "other").toMatch(/other/i);
      expect(checkAttributes({ [name]: { secret } }, String)[name] ?? "other").toMatch(/other/i);
    }
  expect(checkAttributes({ "whaleshark.zebrafish": 1, zebrafish: "zebrafish" }, String)).toEqual(
    {},
  );
});

test("ids, numbers and versions keep only their own shape", () => {
  const id = "0b8e7f0a-6f3c-4c39-9d0e-3f1f6a1f5a11";
  expect(
    checkAttributes(
      {
        "gen_ai.conversation.id": id,
        "whaleshark.project.id": `${id}\n`,
        "gen_ai.usage.input_tokens": 12,
        "gen_ai.usage.output_tokens": -1,
        "gen_ai.usage.reasoning.output_tokens": 1.5,
        "whaleshark.waited": 1.23456,
        "whaleshark.queued": Number.NaN,
        "whaleshark.phone": "yes",
        "service.version": "0.0.1-nightly.20261223.1+1a2b3c4",
        "whaleshark.app.version": "1.0",
      },
      String,
    ),
  ).toEqual({
    "gen_ai.conversation.id": id,
    "gen_ai.usage.input_tokens": 12,
    "whaleshark.waited": 1.235,
    "service.version": "0.0.1-nightly.20261223.1+1a2b3c4",
    "whaleshark.app.version": "1.0",
  });
});

test("the server's own updater is known by its name", () => {
  const app = { "whaleshark.app": "whaleshark-update" };
  expect(checkAttributes(app, String)).toEqual(app);
});

test("the sets hold every agent, method and table there is", () => {
  expect(agentNames).toEqual(expect.arrayContaining(agents.map(({ id }) => id)));
  expect(attributes["whaleshark.method"].of).toEqual(Object.keys(methods));
  const db = new DatabaseSync(":memory:");
  runMigrations({ db, path: "", pending: migrations, from: 0, backupNote: "" });
  const tables = db
    .prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'")
    .all()
    .map(({ name }) => name);
  expect(attributes["db.collection.name"].of).toEqual(expect.arrayContaining(tables));
});

test.each([
  "claude-opus-5-6",
  "claude-sonnet-4-5-20250929",
  "claude-opus-5-5[1m]",
  "gpt-5.3-codex",
  "gpt-4o-mini",
  "o3",
  "xai/grok-code-fast-1",
  "gemini-2.5-pro",
  "qwen3-coder-30b",
  "anthropic/claude-haiku-4.5",
  "deepseek-r1",
])("the public model %s keeps its name", (model) => {
  expect(isPublicModel(model)).toBe(true);
});

test("another model gets a number that stays, and its name is not in what is saved", () => {
  const numbers = new ModelNumbers();
  expect(numbers.name("zebrafish-large")).toBe("other-1");
  expect(numbers.name("our-secret-tune")).toBe("other-2");
  expect(numbers.name("zebrafish-large")).toBe("other-1");
  expect(numbers.name("claude-opus-5-6")).toBe("claude-opus-5-6");
  const saved = numbers.takeChanged()!;
  expect(numbers.takeChanged()).toBeUndefined();
  expect(JSON.stringify(saved)).not.toMatch(/zebrafish|secret/);
  const later = new ModelNumbers(saved);
  expect(later.name("our-secret-tune")).toBe("other-2");
  expect(later.name("a-third-one")).toBe("other-3");
});

test.each([
  ["pnpm test apps/web/src", "test"],
  ["cd app && npx vitest run", "test"],
  ["./gradlew testDebugUnitTest", "test"],
  ["cargo build --release", "build"],
  ["pnpm install", "install"],
  ["pnpm run lint", "lint"],
  ["git status", "git"],
  ["rg -n latest src", "search"],
  ["node server.js --name zebrafish", "other"],
])("the command %s is for %s", (command, kind) => {
  expect(commandKind(command)).toBe(kind);
});
