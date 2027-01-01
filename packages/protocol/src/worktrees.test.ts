import { describe, expect, test } from "vite-plus/test";
import { entityKinds } from "./directory.ts";
import { methodExamples } from "./examples.ts";
import { sessionsStartParamsSchema } from "./sessions.ts";
import { settingsUpdateParamsSchema } from "./settings.ts";
import {
  branchPrefixSchema,
  copyIgnoredSchema,
  isBranchName,
  isBranchPrefix,
  isCopyIgnoredEntry,
  projectsSetWorktreeSettingsParamsSchema,
  projectWorktreeSettingsSchema,
  worktreesPrepareParamsSchema,
  worktreesReleaseParamsSchema,
  worktreeBaseSchema,
  worktreeFolderSchema,
  worktreeSetupActionSchema,
  sessionsWorktreeSetupResultSchema,
  worktreesCleanCachesParamsSchema,
  worktreesCleanCachesResultSchema,
  worktreesRemoveParamsSchema,
  worktreesRemoveResultSchema,
} from "./worktrees.ts";

const project = "3b9e1f4a-62c8-4d0e-a7b5-8c1d2e3f4a5b";

const entries = (list: unknown) => copyIgnoredSchema.safeParse(list).success;
const entry = (text: string) => entries([text]);
const prefix = (text: string) => branchPrefixSchema.safeParse(text).success;
const folder = (text: string) => worktreeFolderSchema.safeParse(text).success;
const base = (value: unknown) => worktreeBaseSchema.safeParse(value).success;
const setting = (params: Record<string, unknown>) =>
  projectsSetWorktreeSettingsParamsSchema.safeParse({ project, ...params });

describe("a copy entry", () => {
  test.each(["config/*.local.json", "a.git", "..."])("accepts %j", (text) => {
    expect(entry(text)).toBe(true);
  });

  test.each([
    ["a middle ..", "a/../b"],
    ["a middle dot", "a/./b"],
    ["a leading slash", "/etc/passwd"],
    ["a part with ** inside it", "a**b"],
    [".git as a middle part", "a/.git/config"],
    ["a newline", "a\nb"],
    ["a C1 control", "a\u0085b"],
    ["202 bytes of 101 two-byte characters", "é".repeat(101)],
  ])("refuses %s", (_, text) => {
    expect(entry(text)).toBe(false);
  });

  test("isCopyIgnoredEntry judges the parts and the characters, not the length", () => {
    expect(isCopyIgnoredEntry("a".repeat(5000))).toBe(true);
    expect(isCopyIgnoredEntry("a/.GiT")).toBe(false);
    expect(isCopyIgnoredEntry("")).toBe(false);
  });
});

describe("a branch prefix", () => {
  test.each([
    ["empty, which forms names of the slug alone", ""],
    ["a folder of two parts", "team/ada/"],
    ["non-ASCII", "é/"],
  ])("accepts %s", (_, text) => {
    expect(prefix(text)).toBe(true);
  });

  test.each([
    ["26 two-byte characters", "é".repeat(26)],
    ["a leading dash", "-x/"],
    ["@{", "a@{/"],
    ["a part starting with a dot", "a/.b/"],
    ["a part ending in .lock", "a.lock/"],
    ["a control character", "a\u0001/"],
  ])("refuses %s", (_, text) => {
    expect(prefix(text)).toBe(false);
  });

  test("refuses every character Git forbids in a name", () => {
    for (const character of " ~^:?*[\\") expect(prefix(`a${character}b/`), character).toBe(false);
  });

  test("a prefix is judged by the name it forms with a slug after it", () => {
    expect(isBranchPrefix("ws/")).toBe(true);
    expect(isBranchPrefix("ws.")).toBe(true);
    expect(isBranchPrefix("ws/.")).toBe(false);
    expect(isBranchPrefix("a".repeat(51))).toBe(false);
  });
});

describe("a worktree folder", () => {
  test("accepts spaces and non-ASCII", () => {
    expect(folder("/home/ada/my worktrees/é")).toBe(true);
  });

  test.each([
    ["a relative path", "worktrees"],
    ["a home shorthand", "~/worktrees"],
    ["4,097 bytes of two-byte characters", "/" + "é".repeat(2048)],
    ["a newline", "/tmp/a\nb"],
  ])("refuses %s", (_, text) => {
    expect(folder(text)).toBe(false);
  });

  test("null restores the default in a settings update, and is not a folder by itself", () => {
    expect(worktreeFolderSchema.safeParse(null).success).toBe(false);
    expect(settingsUpdateParamsSchema.safeParse({ worktreeFolder: null }).success).toBe(true);
  });
});

describe("the settings update", () => {
  test("takes the folder, the prefix, or both, and each alone is enough", () => {
    expect(settingsUpdateParamsSchema.safeParse({ worktreeFolder: "/srv/wt" }).success).toBe(true);
    expect(settingsUpdateParamsSchema.safeParse({ branchPrefix: "" }).success).toBe(true);
    expect(
      settingsUpdateParamsSchema.safeParse({ worktreeFolder: "/srv/wt", branchPrefix: "x/" })
        .success,
    ).toBe(true);
  });

  test.each(["", "🐋".repeat(64)])("takes the display name %j", (displayName) => {
    expect(settingsUpdateParamsSchema.safeParse({ displayName }).success).toBe(true);
  });

  test.each(["x".repeat(65), "a\u0007b", "a "])("refuses the display name %j", (displayName) => {
    expect(settingsUpdateParamsSchema.safeParse({ displayName }).success).toBe(false);
  });

  test("refuses a bad value, even next to a good one, and an empty update", () => {
    expect(
      settingsUpdateParamsSchema.safeParse({ worktreeFolder: "wt", branchPrefix: "x/" }).success,
    ).toBe(false);
    expect(
      settingsUpdateParamsSchema.safeParse({ defaultProjectTrust: "trusted", branchPrefix: "-x" })
        .success,
    ).toBe(false);
    expect(settingsUpdateParamsSchema.safeParse({}).success).toBe(false);
    expect(settingsUpdateParamsSchema.safeParse({ branchPrefix: undefined }).success).toBe(false);
  });
});

describe("a branch name", () => {
  test.each(["release/1.2", "a@b"])("accepts %j", (name) => {
    expect(isBranchName(name)).toBe(true);
  });

  test.each(["-x", "HEAD", "a..b", "a/", "/a", "a."])("refuses %j", (name) => {
    expect(isBranchName(name)).toBe(false);
  });
});

describe("a base", () => {
  test("a local base has a valid branch", () => {
    expect(worktreeBaseSchema.parse({ kind: "local", branch: "main" })).toEqual({
      kind: "local",
      branch: "main",
    });
    expect(base({ kind: "local" })).toBe(false);
    expect(base({ kind: "local", branch: "" })).toBe(false);
    expect(base({ kind: "local", branch: "-x" })).toBe(false);
    expect(base({ kind: "local", branch: "a b" })).toBe(false);
    expect(base({ kind: "local", branch: "HEAD" })).toBe(false);
    expect(base({ kind: "local", branch: "a".repeat(255) })).toBe(true);
    expect(base({ kind: "local", branch: "a".repeat(256) })).toBe(false);
  });

  test("a remote base has a remote and a branch, and an optional fetch flag", () => {
    expect(worktreeBaseSchema.parse({ kind: "remote", remote: "origin", branch: "main" })).toEqual({
      kind: "remote",
      remote: "origin",
      branch: "main",
    });
    for (const fetch of [true, false]) {
      expect(
        worktreeBaseSchema.parse({ kind: "remote", remote: "origin", branch: "main", fetch }),
      ).toEqual({ kind: "remote", remote: "origin", branch: "main", fetch });
    }
    expect(base({ kind: "remote", branch: "main" })).toBe(false);
    expect(base({ kind: "remote", remote: "origin" })).toBe(false);
    expect(base({ kind: "remote", remote: "", branch: "main" })).toBe(false);
    expect(base({ kind: "remote", remote: "origin", branch: "" })).toBe(false);
    expect(base({ kind: "remote", remote: "-origin", branch: "main" })).toBe(false);
    expect(base({ kind: "remote", remote: "origin", branch: "-main" })).toBe(false);
    expect(base({ kind: "remote", remote: "ori gin", branch: "main" })).toBe(false);
    expect(base({ kind: "remote", remote: "origin", branch: "a..b" })).toBe(false);
    expect(base({ kind: "remote", remote: "o".repeat(256), branch: "main" })).toBe(false);
    expect(base({ kind: "remote", remote: "origin", branch: "m".repeat(256) })).toBe(false);
    expect(base({ kind: "remote", remote: "origin", branch: "main", fetch: "yes" })).toBe(false);
    expect(base({ kind: "remote", remote: "origin", branch: "main", fetch: null })).toBe(false);
  });
});

describe("the worktree settings of a project", () => {
  const settings = {
    copyIgnored: [".env"],
    worktreeByDefault: true,
    defaultBase: { kind: "remote", remote: "origin", branch: "main" },
  };

  test("a stored base may hold a name that a client could not send, as long as it is text", () => {
    expect(
      projectWorktreeSettingsSchema.safeParse({
        ...settings,
        defaultBase: { kind: "local", branch: "has space" },
      }).success,
    ).toBe(true);
    expect(
      projectWorktreeSettingsSchema.safeParse({
        ...settings,
        defaultBase: { kind: "local", branch: "has\nnewline" },
      }).success,
    ).toBe(false);
  });
});

describe("a call to set the worktree settings", () => {
  test("needs at least one of the three", () => {
    const refused = setting({});
    expect(refused.success).toBe(false);
    expect(refused.error?.issues.map((issue) => issue.message)).toEqual([
      "expected at least one setting",
    ]);
    expect(setting({ defaultBase: undefined }).success).toBe(false);
  });

  test.each([
    ["a bad entry", { copyIgnored: ["../x"] }],
    ["a bad base", { defaultBase: { kind: "local", branch: "-x" } }],
  ])("refuses %s", (_, fields) => {
    expect(setting(fields).success).toBe(false);
  });
});

describe("a session's worktree in the directory", () => {
  const data = (worktree: unknown) =>
    entityKinds.session.data.safeParse({
      project,
      agent: "fake",
      title: "",
      state: "idle",
      created: 1,
      lastActivity: 1,
      worktree,
    });

  test("is absent from older servers, null without a worktree, or a branch and a state", () => {
    expect(data(undefined).data?.worktree).toBeUndefined();
    expect(data(null).data?.worktree).toBeNull();
    expect(data({ branch: "ws/fix-login", state: "ready" }).data?.worktree).toEqual({
      branch: "ws/fix-login",
      state: "ready",
    });
  });

  test("reads a state this version does not know as missing", () => {
    expect(data({ branch: "ws/x", state: "moving" }).data?.worktree?.state).toBe("missing");
  });

  test.each([
    ["63 whales and three bytes", `${"🐋".repeat(63)}abc`, true],
    ["64 whales", "🐋".repeat(64), false],
    ["a tab", "ws/a\tb", false],
  ])("a branch of %s is %s", (_, branch, accepted) => {
    expect(data({ branch, state: "ready" }).success).toBe(accepted);
  });
});

describe("sessions.start with a worktree", () => {
  const start = (worktree: unknown) =>
    sessionsStartParamsSchema.safeParse({ project, agent: "fake", worktree }).success;

  test("needs a base, and takes a branch or a hint of up to 500 characters", () => {
    expect(start({ base: { kind: "current" } })).toBe(true);
    expect(start({ base: { kind: "current" }, hint: "🐋".repeat(500) })).toBe(true);
    expect(start({ base: { kind: "current" }, hint: "🐋".repeat(501) })).toBe(false);
    expect(start({ base: { kind: "current" }, branch: "a".repeat(500) })).toBe(true);
    expect(start({ base: { kind: "current" }, branch: "a".repeat(501) })).toBe(false);
    expect(start({ hint: "Fix login" })).toBe(false);
    expect(start({ base: { kind: "local", branch: "-x" } })).toBe(false);
  });
});

describe("worktrees.remove", () => {
  const fingerprint = "a".repeat(64);

  test("takes a fingerprint of 64 hexadecimal digits", () => {
    const params = (value: unknown) =>
      worktreesRemoveParamsSchema.safeParse({ session: project, fingerprint: value }).success;
    expect(params(fingerprint)).toBe(true);
    expect(params("a".repeat(63))).toBe(false);
    expect(params("A".repeat(64))).toBe(false);
  });

  test("a result without removal carries the new check, and one with removal none", () => {
    const [check] = methodExamples["worktrees.check"].result;
    expect(worktreesRemoveResultSchema.safeParse({ removed: true }).success).toBe(true);
    expect(worktreesRemoveResultSchema.safeParse({ removed: false }).success).toBe(false);
    expect(worktreesRemoveResultSchema.safeParse({ removed: false, check }).success).toBe(true);
  });
});

test("worktree setup actions identify the attempt and snapshots contain no terminal output", () => {
  const session = "s";
  expect(worktreeSetupActionSchema.safeParse({ session }).success).toBe(false);
  expect(worktreeSetupActionSchema.safeParse({ session, attempt: "" }).success).toBe(false);
  expect(worktreeSetupActionSchema.parse({ session, attempt: "a" })).toEqual({
    session,
    attempt: "a",
  });
  const setup = {
    attempt: "a",
    command: { name: "Build", line: "make" },
    state: "failed",
    started: 1000,
    ended: 1043,
    terminal: "term-1",
    exitCode: 3,
    steps: [
      { kind: "setup", state: "failed", elapsedMs: 43 },
      { kind: "agent", state: "pending" },
    ],
  };
  const result = sessionsWorktreeSetupResultSchema;
  expect(result.parse({ setup: { ...setup, output: "line" } })).toEqual({ setup });
  expect(result.safeParse({ setup: { ...setup, terminal: "/" } }).success).toBe(false);
  expect(result.safeParse({ setup: { ...setup, started: -1 } }).success).toBe(false);
  expect(result.parse({ setup: null })).toEqual({ setup: null });
});

test("cache cleanup accepts only distinct sessions and bounded relative results", () => {
  const params = { plan: "review", sessions: ["s"] };
  expect(worktreesCleanCachesParamsSchema.parse(params)).toEqual(params);
  for (const sessions of [[], ["s", "s"], Array.from({ length: 101 }, (_, i) => String(i))])
    expect(worktreesCleanCachesParamsSchema.safeParse({ ...params, sessions }).success).toBe(false);
  expect(worktreesCleanCachesParamsSchema.safeParse({ ...params, paths: ["a"] }).success).toBe(
    false,
  );
  const valid = (paths: string[], bytes = 1) =>
    worktreesCleanCachesResultSchema.safeParse({
      results: [{ session: "s", outcome: "cleaned", paths, bytes }],
    }).success;
  expect(valid(["src/node_modules"])).toBe(true);
  for (const path of ["../x", "/x", "C:/x", "a/.git"]) expect(valid([path])).toBe(false);
  for (const bytes of [-1, 0.5, 2 ** 53]) expect(valid(["a"], bytes)).toBe(false);
});

test("worktree preparation accepts only a project, base and UUID", () => {
  const example = methodExamples["worktrees.prepare"].params[0];
  const request = worktreesPrepareParamsSchema.parse(example);
  expect(request).toEqual(example);
  for (const extra of [
    { hint: "draft" },
    { attachments: [] },
    { project: "" },
    { base: { kind: "tag" } },
    { preparation: "id" },
  ])
    expect(worktreesPrepareParamsSchema.safeParse({ ...request, ...extra }).success).toBe(false);
  expect(worktreesReleaseParamsSchema.safeParse(request).success).toBe(false);
  const { project, ...worktree } = request;
  expect(sessionsStartParamsSchema.safeParse({ project, agent: "fake", worktree }).success).toBe(
    true,
  );
  expect(settingsUpdateParamsSchema.safeParse({ prepareWorktrees: false }).success).toBe(true);
});
