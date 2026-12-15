import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import { withRecordedResets, planForClient } from "./reset-record.ts";
test("dated Claude reset records are account specific, expire individually and yield to live balances", () => {
  const dir = mkdtempSync(join(tmpdir(), "reset-record-"));
  try {
    const key = "a".repeat(64);
    const credits = [
      { kind: "weekly", count: 1, expiresAt: 30 },
      { kind: "fable", count: 2, expiresAt: 50 },
    ];
    writeFileSync(
      join(dir, "claude-reset-record.json"),
      JSON.stringify({ account: key, recordedAt: 10, credits }),
    );
    const limits = { account: { key }, plan: "Ultra", banked: null, windows: [] };
    const entry = {
      agent: "claudecode",
      limits,
      spendReset: false,
      state: "ok" as const,
      readAt: 20,
      message: null,
    };
    expect(planForClient(entry, dir, 20)).toBe(entry);
    const live = {
      ...entry,
      limits: {
        ...limits,
        banked: 3,
        credits: [
          { kind: "weekly" as const, count: 1, expiresAt: 30 },
          { kind: "fable" as const, count: 2, expiresAt: 50 },
        ],
      },
    };
    expect(planForClient(live, dir, 20).limits).toEqual({ ...limits, banked: 3 });
    expect(planForClient(live, dir, 20, true).limits?.credits).toEqual(credits);
    expect(planForClient(entry, dir, 20, true).limits).toMatchObject({
      credits,
      creditsRecordedAt: 10,
      banked: null,
    });
    expect(withRecordedResets(entry, dir, 30).limits?.credits).toEqual([credits[1]]);
    expect(withRecordedResets(entry, dir, 50)).toBe(entry);
    expect(
      withRecordedResets({ ...entry, limits: { ...limits, banked: 0 } }, dir, 20).limits?.credits,
    ).toBeUndefined();
    expect(
      withRecordedResets(
        { ...entry, limits: { ...limits, account: { key: "b".repeat(64) } } },
        dir,
        20,
      ).limits?.credits,
    ).toBeUndefined();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
