import type { CleanupPlan } from "../sessions/data";

export const proposal = (session: string) =>
  ({
    session,
    branch: "topic/" + session,
    folder: "/trees/" + session,
    present: true,
    branchKept: false,
    why: "merged",
    evidence: { kind: "git", ref: "origin/main" },
  }) as const;

export const plan: CleanupPlan = {
  plan: "opaque/plan",
  proposed: [proposal("a")],
  skipped: [],
  skippedCount: 0,
  forge: "none",
  idleDays: 23,
};
