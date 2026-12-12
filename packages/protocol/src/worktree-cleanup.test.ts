import { expect, test } from "vite-plus/test";
import { entityKinds } from "./directory.ts";
import { encodeMessage } from "./messages.ts";
import { settingsUpdateParamsSchema } from "./settings.ts";
import {
  worktreesCleanupPlanResultSchema,
  worktreesCleanUpParamsSchema,
  worktreesCleanUpResultSchema,
} from "./worktrees.ts";

test("old and new settings and the limits of the idle period", () => {
  const old = { defaultPermissionMode: "ask", defaultProjectTrust: "ask" };
  const schema = entityKinds.settings.data;
  expect(schema.parse(old)).toEqual(old);
  for (const worktreeIdleDays of [1, 365]) {
    for (const worktreeSweep of [false, true]) {
      const next = { ...old, worktreeIdleDays, worktreeSweep };
      expect(schema.parse(next)).toEqual(next);
      expect(schema.omit({ worktreeIdleDays: true, worktreeSweep: true }).parse(next)).toEqual(old);
      expect(settingsUpdateParamsSchema.parse({ worktreeIdleDays })).toEqual({ worktreeIdleDays });
      expect(settingsUpdateParamsSchema.parse({ worktreeSweep })).toEqual({ worktreeSweep });
    }
  }
  for (const update of [
    { worktreeSweep: 1 },
    ...[0, 1.5, 366, null, "14"].map((worktreeIdleDays) => ({ worktreeIdleDays })),
  ]) {
    expect(settingsUpdateParamsSchema.safeParse(update).success).toBe(false);
    expect(schema.safeParse({ ...old, ...update }).success).toBe(false);
  }
});

test("both selections are sets, with branch deletion confined to selected sessions", () => {
  const ids = Array.from({ length: 100 }, (_, i) => String(i));
  const accepts = (remove: string[], deleteBranches: string[] = []) =>
    worktreesCleanUpParamsSchema.safeParse({ plan: "plan", remove, deleteBranches }).success;
  expect(accepts(ids, ids)).toBe(true);
  expect(accepts([])).toBe(false);
  expect(accepts([...ids, "extra"])).toBe(false);
  expect(accepts(["s", "s"])).toBe(false);
  expect(accepts(["s"], ["s", "s"])).toBe(false);
  expect(accepts(["s"], ["other"])).toBe(false);
});

test("the largest escaped plan and batches fit in one frame", () => {
  const escaped = "\u0001";
  const session = (i: number) =>
    String(i)
      .replace(/\d/g, (d) => String.fromCharCode(14 + Number(d)))
      .padStart(200, escaped);
  const branch = '"'.repeat(255);
  const message = escaped.repeat(500);
  const proposed = Array.from({ length: 100 }, (_, i) => ({
    session: session(i),
    branch,
    folder: escaped.repeat(4096),
    present: false,
    why: "merged",
    branchKept: true,
    evidence: { kind: "git", ref: escaped.repeat(524) },
    unpushed: {
      count: 1000,
      more: false,
      commits: Array.from({ length: 10 }, () => ({
        id: "1".repeat(64),
        subject: escaped.repeat(200),
      })),
    },
  }));
  const skipped = Array.from({ length: 500 }, (_, i) => ({
    session: session(i + 100),
    branch,
    reason: "nested_repository",
    message: escaped.repeat(200),
  }));
  const plan = {
    plan: session(999),
    proposed,
    skipped,
    skippedCount: Number.MAX_SAFE_INTEGER,
    forge: "unreachable",
    forgeMessage: message,
    idleDays: 365,
  };
  const size = (result: Record<string, unknown>) =>
    encodeMessage({ type: "reply", id: Number.MAX_SAFE_INTEGER, result }).byteLength;
  const bytes = [size(worktreesCleanupPlanResultSchema.parse(plan))];
  for (const result of [
    { outcome: "refused", code: escaped.repeat(64), message },
    { outcome: "changed" },
    { outcome: "removed", branchDeleted: false, folderLeft: false },
  ]) {
    const results = proposed.map(({ session }) => ({ session, ...result }));
    bytes.push(size(worktreesCleanUpResultSchema.parse({ results })));
    expect(
      worktreesCleanUpResultSchema.safeParse({ results: [...results, results[0]] }).success,
    ).toBe(false);
  }
  expect(Math.max(...bytes)).toBeLessThan(8 * 1024 * 1024);
  expect(bytes).toMatchInlineSnapshot(`
   [
     5741276,
     464266,
     123566,
     127666,
   ]
 `);
  for (const extra of [
    { skipped: [...skipped, skipped[0]] },
    { proposed: [...proposed, proposed[0]] },
    { forgeMessage: message + "x" },
    { proposed: [{ ...proposed[0], evidence: { kind: "git", ref: "x".repeat(525) } }] },
  ]) {
    expect(worktreesCleanupPlanResultSchema.safeParse({ ...plan, ...extra }).success).toBe(false);
  }
});
