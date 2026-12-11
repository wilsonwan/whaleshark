import { describe, expect, test } from "vite-plus/test";
import { session } from "../test/sessions";
import { keepIdentity } from "./archived";
import { noArchived, type ArchivedList } from "./data";

describe("the drawer's list", () => {
  const before: ArchivedList = { ...noArchived, sessions: [session("a", { archivedAt: 1 })] };

  test("keeps its identity when nothing in it changed", () => {
    expect(keepIdentity(before, { ...before, sessions: [...before.sessions] })).toBe(before);
  });

  test.each<Partial<ArchivedList>>([
    { sessions: [] },
    { sessions: [session("a", { archivedAt: 2 })] },
    { loaded: true },
    { more: false },
    { full: true },
    { loading: true },
    { failure: { message: "No" } },
  ])("is replaced when it changes to %o", (change) => {
    const next = { ...before, ...change };
    expect(keepIdentity(before, next)).toBe(next);
  });
});
