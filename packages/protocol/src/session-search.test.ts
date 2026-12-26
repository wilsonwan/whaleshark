import { expect, test } from "vite-plus/test";
import { sessionSearchSchema } from "./directory.ts";
import { matchSession } from "./session-search.ts";
import { sessionsArchivedParamsSchema, sessionsArchivedResultSchema } from "./sessions.ts";

test("the directory fits every stored link with its full title", () => {
  const link = { number: 1, title: "🐋".repeat(300) };
  const links = Array.from({ length: 100 }, () => link);
  expect(sessionSearchSchema.parse({ links })).toEqual({ links });
  expect(sessionSearchSchema.safeParse({ links: [...links, link] }).success).toBe(false);
  expect(
    sessionSearchSchema.safeParse({ links: [{ ...link, title: link.title + "a" }] }).success,
  ).toBe(false);
});

test("an exact number wins even when the title and another link contain it", () => {
  const session = {
    title: "Fix #142",
    worktree: { branch: "fix/142" },
    search: {
      links: [
        { number: 1, title: "See #142" },
        { number: 142, title: "Finish setup" },
      ],
    },
  };
  for (const query of ["142", "#142"])
    expect(matchSession(session, "Demo", [query])).toEqual({
      exact: true,
      reason: "#142 Finish setup",
    });
  expect(matchSession(session, "Demo", ["finish", "setup"])).toEqual({
    exact: false,
    reason: "#142 Finish setup",
  });
  expect(matchSession(session, "Demo", ["fix/142"])).toEqual({ exact: true, reason: "fix/142" });
  expect(
    matchSession({ ...session, search: { branch: "new", links: [] } }, "Demo", ["new"]),
  ).toEqual({ exact: true, reason: "new" });
});

test("the archive cursor preserves both stages of a search", () => {
  for (const phase of ["exact", "ordinary"]) {
    const next = {
      at: 1,
      id: "last",
      resume: { phase, after: phase === "exact" ? null : { at: 5, id: "title" } },
    };
    const page = sessionsArchivedResultSchema.parse({ epoch: "e", sessions: [], next });
    const request = sessionsArchivedParamsSchema.parse({ query: "main", before: page.next });
    expect(request.before).toEqual(next);
  }
});
