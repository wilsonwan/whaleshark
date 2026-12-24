import { describe, expect, test } from "vite-plus/test";
import { entityKinds, maxWorktreeBranchBytes } from "./directory.ts";
import { methodExamples } from "./examples.ts";
import { sessionsStartParamsSchema } from "./sessions.ts";
import { settingsUpdateParamsSchema } from "./settings.ts";
import {
  branchPrefixSchema,
  copyIgnoredSchema,
  defaultBranchPrefix,
  defaultCopyIgnored,
  isBranchName,
  isBranchPrefix,
  isCopyIgnoredEntry,
  projectsSetWorktreeSettingsParamsSchema,
  projectWorktreeSettingsSchema,
  worktreeBaseSchema,
  worktreeFolderSchema,
  worktreesBasesParamsSchema,
  worktreesBasesResultSchema,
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

describe("the worktree examples", () => {
  test("every example of the two methods parses, and parses back to itself", () => {
    for (const example of methodExamples["worktrees.bases"].params) {
      expect(worktreesBasesParamsSchema.parse(example)).toEqual(example);
    }
    for (const example of methodExamples["worktrees.bases"].result) {
      expect(worktreesBasesResultSchema.parse(example)).toEqual(example);
    }
    for (const example of methodExamples["projects.setWorktreeSettings"].params) {
      expect(projectsSetWorktreeSettingsParamsSchema.parse(example)).toEqual(example);
    }
  });

  test("the defaults are the ones the issue names", () => {
    expect(defaultCopyIgnored).toEqual([".env", ".env.*"]);
    expect(defaultBranchPrefix).toBe("whaleshark/");
  });
});

describe("a copy entry", () => {
  test.each([
    ".env",
    ".env.*",
    "config/*.local.json",
    "a/b/c",
    "?",
    "*",
    "file with spaces",
    ".gitignore",
    ".github",
    "a.git",
    "...",
    "é".repeat(100),
    "a".repeat(200),
  ])("accepts %j", (text) => {
    expect(entry(text)).toBe(true);
  });

  test.each([
    ["empty", ""],
    ["a single dot", "."],
    ["two dots", ".."],
    ["a leading ..", "../x"],
    ["a middle ..", "a/../b"],
    ["a trailing ..", "a/.."],
    ["a middle dot", "a/./b"],
    ["a leading slash", "/etc/passwd"],
    ["a trailing slash", "a/"],
    ["an empty part", "a//b"],
    ["a part that is **", "**"],
    ["a part with ** inside it", "a**b"],
    ["** in a middle part", "a/**/b"],
    ["***", "***"],
    [".git", ".git"],
    [".GIT", ".GIT"],
    [".Git", ".Git"],
    [".git as a middle part", "a/.git/config"],
    [".git as the last part", "a/.git"],
    ["a newline", "a\nb"],
    ["a NUL", "a\u0000b"],
    ["a tab", "a\tb"],
    ["a DEL", "a\u007fb"],
    ["a C1 control", "a\u0085b"],
    ["201 bytes", "a".repeat(201)],
    ["202 bytes of 101 two-byte characters", "é".repeat(101)],
  ])("refuses %s", (_, text) => {
    expect(entry(text)).toBe(false);
  });

  test("isCopyIgnoredEntry judges the parts and the characters, not the length", () => {
    expect(isCopyIgnoredEntry("a".repeat(5000))).toBe(true);
    expect(isCopyIgnoredEntry("a/.GiT")).toBe(false);
    expect(isCopyIgnoredEntry("")).toBe(false);
  });

  test("a list holds 30 entries at most", () => {
    expect(entries([])).toBe(true);
    expect(entries(Array.from({ length: 30 }, (_, index) => `f${index}`))).toBe(true);
    expect(entries(Array.from({ length: 31 }, (_, index) => `f${index}`))).toBe(false);
  });

  test("a list refuses the whole when one entry is bad, and an entry that is not text", () => {
    expect(entries([".env", ".."])).toBe(false);
    expect(entries([".env", 3])).toBe(false);
    expect(entries(".env")).toBe(false);
  });

  test("a list may hold the same entry twice", () => {
    expect(entries([".env", ".env"])).toBe(true);
  });
});

describe("a branch prefix", () => {
  test.each([
    ["the default", "ws/"],
    ["empty, which forms names of the slug alone", ""],
    ["no slash", "ws"],
    ["a folder of two parts", "team/ada/"],
    ["a dash inside", "my-team/"],
    ["50 bytes", "a".repeat(49) + "/"],
    ["non-ASCII", "é/"],
  ])("accepts %s", (_, text) => {
    expect(prefix(text)).toBe(true);
  });

  test.each([
    ["51 bytes", "a".repeat(50) + "/"],
    ["26 two-byte characters", "é".repeat(26)],
    ["a leading dash", "-x/"],
    ["a leading slash", "/ws/"],
    ["an empty part", "a//"],
    ["a space", "my team/"],
    ["a colon", "a:b/"],
    ["a tilde", "a~/"],
    ["a caret", "a^/"],
    ["a question mark", "a?/"],
    ["an asterisk", "a*/"],
    ["a bracket", "a[/"],
    ["a backslash", "a\\/"],
    ["two dots", "a..b/"],
    ["@{", "a@{/"],
    ["a part starting with a dot", "a/.b/"],
    ["a part ending in .lock", "a.lock/"],
    ["a control character", "a\u0001/"],
    ["a newline", "a\n/"],
    ["a DEL", "a\u007f/"],
  ])("refuses %s", (_, text) => {
    expect(prefix(text)).toBe(false);
  });

  test("a prefix is judged by the name it forms with a slug after it", () => {
    expect(isBranchPrefix("ws/")).toBe(true);
    expect(isBranchPrefix("ws.")).toBe(true);
    expect(isBranchPrefix("ws/.")).toBe(false);
    expect(isBranchPrefix("a".repeat(51))).toBe(false);
  });

  test("a value that is not text is refused", () => {
    expect(branchPrefixSchema.safeParse(null).success).toBe(false);
    expect(branchPrefixSchema.safeParse(3).success).toBe(false);
  });
});

describe("a worktree folder", () => {
  test.each([
    ["the root", "/"],
    ["an absolute path", "/home/ada/worktrees"],
    ["a trailing slash", "/home/ada/worktrees/"],
    ["spaces and non-ASCII", "/home/ada/my worktrees/é"],
    ["4,096 bytes", "/" + "a".repeat(4095)],
  ])("accepts %s", (_, text) => {
    expect(folder(text)).toBe(true);
  });

  test.each([
    ["empty", ""],
    ["a relative path", "worktrees"],
    ["a dot path", "./worktrees"],
    ["a home shorthand", "~/worktrees"],
    ["a leading space", " /tmp/a"],
    ["4,097 bytes", "/" + "a".repeat(4096)],
    ["4,097 bytes of two-byte characters", "/" + "é".repeat(2048)],
    ["a newline", "/tmp/a\nb"],
    ["a NUL", "/tmp/a\u0000b"],
    ["a tab", "/tmp/a\tb"],
    ["a DEL", "/tmp/a\u007fb"],
    ["a C1 control", "/tmp/a\u0085b"],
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

  test.each(["", "Studio", "🐋".repeat(64), 'Ada\'s "big" box'])(
    "takes the display name %j",
    (displayName) => {
      expect(settingsUpdateParamsSchema.safeParse({ displayName }).success).toBe(true);
    },
  );

  test("takes a known display icon or none, and refuses any other", () => {
    for (const displayIcon of ["", "mini-pc", "board"])
      expect(settingsUpdateParamsSchema.safeParse({ displayIcon }).success).toBe(true);
    for (const displayIcon of ["toaster", "Server", null, 3])
      expect(settingsUpdateParamsSchema.safeParse({ displayIcon }).success).toBe(false);
  });

  test.each(["x".repeat(65), "a\u0007b", "a\nb", " a", "a ", "  ", null, 3])(
    "refuses the display name %j",
    (displayName) => {
      expect(settingsUpdateParamsSchema.safeParse({ displayName }).success).toBe(false);
    },
  );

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
  test.each(["main", "ws/fix-login", "release/1.2", "a.b", "é", "a@b"])("accepts %j", (name) => {
    expect(isBranchName(name)).toBe(true);
  });

  test.each(["", "-x", "HEAD", "a b", "a..b", "a/", "/a", "a//b", "a.", "a.lock", "a/.b", "a@{b"])(
    "refuses %j",
    (name) => {
      expect(isBranchName(name)).toBe(false);
    },
  );
});

describe("a base", () => {
  test("the current commit has no other field", () => {
    expect(worktreeBaseSchema.parse({ kind: "current" })).toEqual({ kind: "current" });
    expect(worktreeBaseSchema.parse({ kind: "current", branch: "main" })).toEqual({
      kind: "current",
    });
  });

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

  test("another kind, or none, is refused", () => {
    expect(base({ kind: "tag", name: "v1" })).toBe(false);
    expect(base({})).toBe(false);
    expect(base(null)).toBe(false);
    expect(base("current")).toBe(false);
  });
});

describe("the worktree settings of a project", () => {
  const settings = {
    copyIgnored: [".env"],
    worktreeByDefault: true,
    defaultBase: { kind: "remote", remote: "origin", branch: "main" },
  };

  test("holds the list, the flag and a base or null", () => {
    expect(projectWorktreeSettingsSchema.parse(settings)).toEqual(settings);
    expect(
      projectWorktreeSettingsSchema.parse({ ...settings, defaultBase: null, copyIgnored: [] }),
    ).toEqual({ ...settings, defaultBase: null, copyIgnored: [] });
  });

  test.each(["copyIgnored", "worktreeByDefault", "defaultBase"])("needs %s", (name) => {
    const without: Record<string, unknown> = { ...settings };
    delete without[name];
    expect(projectWorktreeSettingsSchema.safeParse(without).success).toBe(false);
  });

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

describe("the bases result", () => {
  const result = {
    current: { branch: "main", commit: "4f2a9c1" },
    local: [{ branch: "main" }],
    remote: [{ remote: "origin", branch: "main" }],
    default: { kind: "current" },
    truncated: false,
    omitted: 0,
    defaults: { copyIgnored: [".env"], worktreeByDefault: false, defaultBase: null },
  };
  const parses = (fields: Record<string, unknown>) =>
    worktreesBasesResultSchema.safeParse({ ...result, ...fields }).success;

  test("takes a detached head and a repository with no commit", () => {
    expect(parses({ current: { branch: null, commit: null } })).toBe(true);
  });

  test("holds 200 local and 500 remote branches at most", () => {
    const locals = (count: number) =>
      Array.from({ length: count }, (_, index) => ({ branch: `b${index}` }));
    const remotes = (count: number) =>
      Array.from({ length: count }, (_, index) => ({ remote: "origin", branch: `b${index}` }));
    expect(parses({ local: locals(200), remote: remotes(500) })).toBe(true);
    expect(parses({ local: locals(201) })).toBe(false);
    expect(parses({ remote: remotes(501) })).toBe(false);
  });

  test("refuses a name over 255 bytes or with a control character", () => {
    expect(parses({ local: [{ branch: "a".repeat(255) }] })).toBe(true);
    expect(parses({ local: [{ branch: "a".repeat(256) }] })).toBe(false);
    expect(parses({ local: [{ branch: "a\u0001" }] })).toBe(false);
    expect(parses({ remote: [{ remote: "origin", branch: "a\u007f" }] })).toBe(false);
  });

  test("refuses a commit id that is not hexadecimal, and a negative or fractional omitted count", () => {
    expect(parses({ current: { branch: "main", commit: "XYZ1234" } })).toBe(false);
    expect(parses({ current: { branch: "main", commit: "abc" } })).toBe(false);
    expect(parses({ omitted: -1 })).toBe(false);
    expect(parses({ omitted: 1.5 })).toBe(false);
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
    ["an empty list", { copyIgnored: [] }],
    ["a flag that is false", { worktreeByDefault: false }],
    ["a base of null, which restores the rule", { defaultBase: null }],
    ["a base", { defaultBase: { kind: "local", branch: "main" } }],
    ["all three", { copyIgnored: [".env"], worktreeByDefault: true, defaultBase: null }],
  ])("accepts %s", (_, fields) => {
    expect(setting(fields).success).toBe(true);
  });

  test.each([
    ["a bad entry", { copyIgnored: ["../x"] }],
    ["31 entries", { copyIgnored: Array.from({ length: 31 }, (_, index) => `f${index}`) }],
    ["a flag that is not a boolean", { worktreeByDefault: "yes" }],
    ["a flag of null", { worktreeByDefault: null }],
    ["a list of null", { copyIgnored: null }],
    ["a bad base", { defaultBase: { kind: "local", branch: "-x" } }],
    ["a bad entry beside good fields", { worktreeByDefault: true, copyIgnored: [".git"] }],
  ])("refuses %s", (_, fields) => {
    expect(setting(fields).success).toBe(false);
  });

  test("needs a project", () => {
    expect(
      projectsSetWorktreeSettingsParamsSchema.safeParse({ worktreeByDefault: true }).success,
    ).toBe(false);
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
    ["255 bytes of ASCII", "b".repeat(maxWorktreeBranchBytes), true],
    ["255 double quotes", '"'.repeat(maxWorktreeBranchBytes), true],
    ["63 whales and three bytes", `${"🐋".repeat(63)}abc`, true],
    ["256 bytes", "b".repeat(maxWorktreeBranchBytes + 1), false],
    ["64 whales", "🐋".repeat(64), false],
    ["an empty name", "", false],
    ["a tab", "ws/a\tb", false],
    ["a delete character", "ws/a\u007fb", false],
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
