import { existsSync, globSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import { load } from "./repository-yaml.ts";

type Fields = Record<string, unknown>;
type Workflow = { on: Fields; permissions: unknown; jobs: Record<string, Fields> };
const parts = ["KEYSTORE", "STORE_PASSWORD", "KEY_ALIAS", "KEY_PASSWORD"];
const stableSigning = parts.map((part) => "ANDROID_RELEASE_" + part);
const nightlySigning = parts.map((part) => "ANDROID_NIGHTLY_" + part);
const signing = [...stableSigning, ...nightlySigning];
type Signer = { environment: string; secrets: string[] };
type Policy = {
  events: string[];
  push?: Fields;
  after?: Fields;
  grants?: Record<string, Fields>;
  signers?: Record<string, Signer>;
  declares?: string[];
  forwards?: Record<string, string[]>;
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
    push: { tags: ["v*", "!v*-nightly.*"] },
    grants: { draft: { contents: "write" } },
    forwards: { android: stableSigning },
    calls: { build: "release-build.yml", android: "android-release.yml" },
  },
  "nightly.yml": {
    events: ["workflow_run", "schedule", "workflow_dispatch"],
    after: { workflows: ["check"], types: ["completed"], branches: ["main"] },
    grants: {
      plan: { contents: "read", actions: "read" },
      publish: { contents: "write", "pull-requests": "read" },
    },
    signers: { sign: { environment: "nightly", secrets: ["NIGHTLY_SIGNING_KEY"] } },
    forwards: { android: nightlySigning },
    calls: { build: "release-build.yml", android: "android-release.yml" },
  },
  "release-build.yml": { events: ["workflow_call"] },
  "android-release.yml": {
    events: ["workflow_call", "workflow_dispatch"],
    declares: signing,
    signers: {
      sign: {
        environment: "${{ inputs.nightly && 'nightly' || 'release' }}",
        secrets: signing,
      },
    },
  },
};
const references = (names: readonly string[]) =>
  Object.fromEntries(names.map((name) => [name, "${{ secrets." + name + " }}"]));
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
          ? "may reference only its named signing secrets"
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
  expect(
    on.workflow_run,
    `${file} must restrict workflow_run to ${JSON.stringify(policy.after)}.`,
  ).toEqual(policy.after);
  expect(permissions, `${file} must grant only contents read permission by default.`).toEqual({
    contents: "read",
  });
  inspect(file, rest);
  for (const [event, options] of Object.entries(on)) {
    if (event === "workflow_call" && policy.declares) {
      const { secrets, ...other } = options as Fields;
      expect(
        Object.keys((secrets as Fields) ?? {}).sort(),
        `${file} must declare only the Android signing secrets.`,
      ).toEqual([...policy.declares].sort());
      inspect(file, other);
    } else inspect(file + "." + event, options);
  }
  for (const [name, job] of Object.entries(jobs)) {
    const path = file + " jobs." + name;
    const { permissions: grant, secrets, uses, ...fields } = job;
    if (grant !== undefined)
      expect(grant, `${path} may grant contents write only to a publishing job.`).toEqual(
        policy.grants?.[name] ?? { contents: "read" },
      );
    if (uses !== undefined || policy.calls?.[name]) {
      const target = policy.calls?.[name];
      expect(uses, `${path} may call only its designated release workflow.`).toBe(
        target && "./.github/workflows/" + target,
      );
    } else
      expect(job["runs-on"], `${path} must run on a GitHub-hosted runner.`).toMatch(
        /^(?:ubuntu|windows|macos)-(?:latest|\d+(?:\.\d+)?)(?:-arm|-intel)?$/,
      );
    const signer = policy.signers?.[name];
    expect(job.environment, `${path} must use only its own signing environment.`).toBe(
      signer?.environment,
    );
    const forwarded = policy.forwards?.[name];
    expect(secrets, `${path} must forward exactly its named signing secrets, if any.`).toEqual(
      forwarded && references(forwarded),
    );
    inspect(path, fields, signer?.secrets);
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
  const environment = "${{ inputs.nightly && 'nightly' || 'release' }}";
  const sign = { ...hosted, environment, env: references(signing) };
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
  ).toThrow("only the Android signing");
  expect(() => workflow("release-build.yml", ci)).toThrow("workflow_call");
  for (const jobs of Array.of<Record<string, Fields>>(
    { sign: { ...sign, environment: "dev" } },
    { sign: { ...sign, environment: "release" } },
    { sign: { ...sign, env: { x: "${{ secrets.UNKNOWN }}" } } },
    { other: sign },
  ))
    expect(() => workflow("android-release.yml", { ...android, jobs })).toThrow();
  const draft = { ...hosted, permissions: { contents: "write" } };
  const forward = {
    uses: "./.github/workflows/android-release.yml",
    secrets: references(stableSigning),
  };
  const release = {
    on: { push: { tags: ["v*", "!v*-nightly.*"] } },
    permissions: read,
    jobs: { draft, build: call, android: forward },
  };
  workflow("release.yml", release);
  expect(() => workflow("release.yml", { ...release, on: { push: { tags: ["v*"] } } })).toThrow(
    "restrict push",
  );
  for (const jobs of Array.of<Record<string, Fields>>(
    { other: draft },
    { android: { ...forward, secrets: "inherit" } },
    { android: { ...forward, secrets: {} } },
    { android: { ...forward, secrets: references(nightlySigning) } },
    { android: { ...forward, secrets: references(signing) } },
    { android: { ...forward, uses: call.uses } },
    { draft: { ...draft, permissions: { actions: "write" } } },
  ))
    expect(() => workflow("release.yml", { ...release, jobs })).toThrow();
});
test("a nightly signs and publishes only in its own jobs, and never for a pull request", () => {
  const read = (file: string) =>
    load(readFileSync(".github/workflows/" + file, "utf8")) as Workflow;
  const nightly = read("nightly.yml");
  const { plan, build, android, sign, publish } = nightly.jobs;
  const changed = (jobs: Record<string, Fields>) => () =>
    workflow("nightly.yml", { ...nightly, jobs: { ...nightly.jobs, ...jobs } });
  changed({})();
  for (const event of ["pull_request", "pull_request_target", "push"])
    expect(() =>
      workflow("nightly.yml", { ...nightly, on: { ...nightly.on, [event]: null } }),
    ).toThrow("must run only on");
  const after = nightly.on.workflow_run as Fields;
  for (const other of [
    null,
    { ...after, branches: undefined },
    { ...after, branches: ["main", "next"] },
    { ...after, workflows: ["check", "Draft a release"] },
  ])
    expect(() =>
      workflow("nightly.yml", { ...nightly, on: { ...nightly.on, workflow_run: other } }),
    ).toThrow("restrict workflow_run");
  const key = references(["NIGHTLY_SIGNING_KEY"]);
  for (const jobs of Array.of<Record<string, Fields>>(
    { plan: { ...plan, permissions: { contents: "write" } } },
    { plan: { ...plan, env: key } },
    { plan: { ...plan, environment: "nightly" } },
    { build: { ...build, secrets: key } },
    { android: { ...android, secrets: "inherit" } },
    { android: { ...android, secrets: references(stableSigning) } },
    { sign: { ...sign, environment: "release" } },
    { sign: { ...sign, permissions: { contents: "write" } } },
    { sign: { ...sign, env: references(nightlySigning) } },
    { publish: { ...publish, env: key } },
    { publish: { ...publish, environment: "nightly" } },
    { publish: { ...publish, permissions: { contents: "write", actions: "write" } } },
    { other: { ...hosted, permissions: { contents: "write" } } },
  ))
    expect(changed(jobs), JSON.stringify(jobs).slice(0, 80)).toThrow();
  const { sign: signer } = read("android-release.yml").jobs;
  expect(signer.if).toBe("github.event_name != 'pull_request'");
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
