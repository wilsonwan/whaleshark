import { existsSync, globSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import { load } from "./repository-yaml.ts";

type Fields = Record<string, unknown>;
type Workflow = { on: Fields; permissions: unknown; jobs: Record<string, Fields> };
const signing = [
  "ANDROID_RELEASE_KEYSTORE",
  "ANDROID_RELEASE_STORE_PASSWORD",
  "ANDROID_RELEASE_KEY_ALIAS",
  "ANDROID_RELEASE_KEY_PASSWORD",
];
type Policy = {
  events: string[];
  push?: Fields;
  write?: string;
  read?: string;
  forward?: string;
  calls?: Record<string, string>;
};
const ordinary: Policy = { events: ["pull_request", "push"], push: { branches: ["main"] } };
const policies: Record<string, Policy> = {
  "check.yml": {
    ...ordinary,
    calls: {
      "release-dry-run": "release-build.yml",
      "release-dry-run-nightly": "release-build.yml",
    },
  },
  "release.yml": {
    events: ["push"],
    push: { tags: ["v*"] },
    write: "draft",
    forward: "android",
    calls: { build: "release-build.yml", android: "android-release.yml" },
  },
  "release-build.yml": { events: ["workflow_call"] },
  "android-release.yml": { events: ["workflow_call", "workflow_dispatch"], read: "sign" },
};
function action(value: string) {
  if (value.split("/").includes("..")) return false;
  return (
    /^\.\/[\w./-]+$/.test(value) ||
    /^(?:actions|github)\/[\w.-]+(?:\/[\w.-]+)*@[a-f\d]{40}$/i.test(value)
  );
}
function inspector(
  read: (file: string) => string | undefined = (file) =>
    existsSync(file) ? readFileSync(file, "utf8") : undefined,
) {
  const visited = new Set<string>();
  function local(directory: string) {
    const files = ["action.yml", "action.yaml"].map((name) => join(directory, name));
    if (files.some((file) => visited.has(file))) return;
    for (const file of files) {
      const text = read(file);
      if (text === undefined) continue;
      visited.add(file);
      inspect(file, load(text));
      return;
    }
    throw new Error(`${directory} must contain an action.yml or action.yaml manifest.`);
  }
  function inspect(path: string, value: unknown, allowed: string[] = []) {
    if (typeof value === "string") {
      const expressions = path.endsWith(".if")
        ? [value]
        : (value.match(/\$\{\{[\s\S]*?\}\}/g) ?? []);
      for (const expression of expressions) {
        const remaining = expression.replace(/\bsecrets\.([\w-]+)/gi, (reference, key: string) =>
          allowed.includes(key) ? "" : reference,
        );
        const rule = allowed.length
          ? "may reference only the four named Android signing secrets"
          : "must not reference secrets";
        expect(remaining, `${path} ${rule}.`).not.toMatch(/\bsecrets\b/i);
      }
    } else if (value && typeof value === "object") {
      for (const [key, child] of Object.entries(value)) {
        if (key === "uses") {
          expect(
            action(String(child)),
            `${path} must use a local action or an actions/github owner pinned to a full commit SHA. Found ${child}.`,
          ).toBe(true);
          if (typeof child === "string" && child.startsWith("./")) local(child);
        }
        if (key === "secrets") throw new Error(`${path} must not inherit or pass secrets.`);
        inspect(path + "." + key, child, allowed);
      }
    }
  }
  return inspect;
}
function workflow(file: string, data: Workflow, inspect = inspector()) {
  const policy = policies[file] ?? ordinary;
  const { on, permissions, jobs, ...rest } = data;
  expect(on, `${file} must declare triggers under on.`).toBeTypeOf("object");
  expect(jobs, `${file} must define jobs.`).toBeTypeOf("object");
  expect(
    Object.keys(on).sort(),
    `${file} must run only on ${policy.events.join(" and ")}.`,
  ).toEqual([...policy.events].sort());
  expect(on.push, `${file} must restrict push to ${JSON.stringify(policy.push)}.`).toEqual(
    policy.push,
  );
  expect(permissions, `${file} must grant only contents read permission by default.`).toEqual({
    contents: "read",
  });
  inspect(file, rest);
  for (const [event, options] of Object.entries(on)) {
    if (event === "workflow_call" && policy.read) {
      const { secrets, ...other } = options as Fields;
      expect(
        Object.keys((secrets as Fields) ?? {}).sort(),
        `${file} must declare only the four Android signing secrets.`,
      ).toEqual([...signing].sort());
      inspect(file, other);
    } else inspect(file + "." + event, options);
  }
  for (const [name, job] of Object.entries(jobs)) {
    const path = file + " jobs." + name;
    const { permissions: grant, secrets, uses, ...fields } = job;
    if (grant !== undefined)
      expect(grant, `${path} may grant contents write only to the release draft job.`).toEqual({
        contents: name === policy.write ? "write" : "read",
      });
    if (uses !== undefined || policy.calls?.[name]) {
      const target = policy.calls?.[name];
      expect(uses, `${path} may call only its designated release workflow.`).toBe(
        target && "./.github/workflows/" + target,
      );
    } else
      expect(job["runs-on"], `${path} must run on a GitHub-hosted runner.`).toMatch(
        /^(?:ubuntu|windows|macos)-(?:latest|\d+(?:\.\d+)?)(?:-arm|-intel)?$/,
      );
    if (name === policy.read)
      expect(job.environment, `${path} must sign in the release environment.`).toBe("release");
    if (name === policy.forward) {
      expect(
        secrets,
        `${path} must forward exactly the four signing secrets by name to Android.`,
      ).toEqual(Object.fromEntries(signing.map((key) => [key, "${{ secrets." + key + " }}"])));
    } else expect(secrets, `${path} must not inherit or pass secrets.`).toBeUndefined();
    inspect(path, fields, name === policy.read ? signing : []);
  }
}

for (const file of readdirSync(".github/workflows"))
  test(file + " follows workflow rules", () =>
    workflow(file, load(readFileSync(".github/workflows/" + file, "utf8")) as Workflow),
  );
for (const file of globSync(".github/actions/**/action.{yml,yaml}"))
  test(file + " pins actions", () => inspector()(file, load(readFileSync(file, "utf8"))));

const read = { contents: "read" };
const hosted = { "runs-on": "ubuntu-latest" };
const ci = {
  on: { pull_request: null, push: { branches: ["main"] } },
  permissions: read,
  jobs: { run: hosted },
};
test("new workflows inherit the CI restrictions", () => {
  workflow("new.yml", ci);
  workflow("new.yml", { ...ci, jobs: { run: { ...hosted, name: "Check secrets." } } });
  expect(() =>
    workflow("new.yml", {
      ...ci,
      jobs: { draft: { ...hosted, permissions: { contents: "write" } } },
    }),
  ).toThrow("contents write");
  expect(() =>
    workflow("new.yml", { ...ci, jobs: { run: { ...hosted, if: "secrets.KEY" } } }),
  ).toThrow("must not reference secrets");
  for (const change of [
    { on: { pull_request_target: null, push: ci.on.push } },
    { on: { ...ci.on, push: { branches: ["dev"] } } },
    { permissions: "write-all" },
    { env: { x: "${{ secrets.KEY }}" } },
  ])
    expect(() => workflow("new.yml", { ...ci, ...change })).toThrow();
  for (const change of [
    { "runs-on": "self-hosted" },
    { permissions: { contents: "write" } },
    { secrets: "inherit" },
    { env: { X: "${{ secrets['KEY'] }}" } },
    { uses: "./.github/workflows/release-build.yml" },
    { steps: [{ uses: "other/action@main" }] },
  ])
    expect(() => workflow("new.yml", { ...ci, jobs: { run: { ...hosted, ...change } } })).toThrow();
});
test("release exceptions belong to specific workflows and jobs", () => {
  const call = { uses: "./.github/workflows/release-build.yml" };
  workflow("check.yml", { ...ci, jobs: { "release-dry-run": call } });
  workflow("release-build.yml", { ...ci, on: { workflow_call: null } });
  const values = Object.fromEntries(signing.map((key) => [key, "${{ secrets." + key + " }}"]));
  const sign = { ...hosted, environment: "release", env: values };
  const android = {
    on: {
      workflow_dispatch: null,
      workflow_call: { secrets: Object.fromEntries(signing.map((key) => [key, {}])) },
    },
    permissions: read,
    jobs: { sign },
  };
  workflow("android-release.yml", android);
  expect(() =>
    workflow("android-release.yml", {
      ...android,
      on: { workflow_dispatch: null, workflow_call: { secrets: { EXTRA: {} } } },
    }),
  ).toThrow("four Android");
  expect(() => workflow("release-build.yml", ci)).toThrow("workflow_call");
  for (const jobs of Array.of<Record<string, Fields>>(
    { sign: { ...sign, environment: "dev" } },
    { sign: { ...sign, env: { x: "${{ secrets.UNKNOWN }}" } } },
    { other: sign },
  ))
    expect(() => workflow("android-release.yml", { ...android, jobs })).toThrow();
  const draft = { ...hosted, permissions: { contents: "write" } };
  const forward = { uses: "./.github/workflows/android-release.yml", secrets: values };
  const release = {
    on: { push: { tags: ["v*"] } },
    permissions: read,
    jobs: { draft, build: call, android: forward },
  };
  workflow("release.yml", release);
  for (const jobs of Array.of<Record<string, Fields>>(
    { other: draft },
    { android: { ...forward, secrets: "inherit" } },
    { android: { ...forward, secrets: {} } },
    { android: { ...forward, uses: call.uses } },
    { draft: { ...draft, permissions: { actions: "write" } } },
  ))
    expect(() => workflow("release.yml", { ...release, jobs })).toThrow();
});
test("only local actions and full GitHub pins are allowed", () => {
  const sha = "a".repeat(40);
  for (const value of [
    "./.github/actions/install",
    "actions/cache/restore@" + sha,
    "github/test@" + sha,
  ])
    expect(action(value)).toBe(true);
  for (const value of [
    "./../outside",
    "actions/cache@v1",
    "other/cache@" + sha,
    "actions/cache@" + sha + "a",
    "github/test@" + sha.slice(1),
    "github/test@" + "z".repeat(40),
  ])
    expect(action(value)).toBe(false);
});

test("workflows follow local actions outside .github, including cycles", () => {
  const data = { ...ci, jobs: { run: { ...hosted, steps: [{ uses: "./scripts" }] } } };
  const files = new Map([
    [join("scripts", "action.yml"), "runs: {steps: [{uses: ./nested}]}"],
    [join("nested", "action.yaml"), "runs: {steps: [{uses: ./scripts}]}"],
  ]);
  const check = () =>
    workflow(
      "new.yml",
      data,
      inspector((file) => files.get(file)),
    );
  check();
  files.set(join("nested", "action.yaml"), "runs: {steps: [{uses: actions/checkout@v7}]}");
  expect(check).toThrow("actions/checkout@v7");
  files.set(join("scripts", "action.yml"), "runs: {steps: [{uses: actions/setup-node@v6}]}");
  expect(check).toThrow("actions/setup-node@v6");
  files.clear();
  expect(check).toThrow("manifest");
});
