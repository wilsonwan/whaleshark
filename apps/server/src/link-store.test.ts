import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { maxSessionLinks, pullRequestSchema } from "@whaleshark/protocol";
import { expect, test } from "vite-plus/test";
import { LinkStore, type NewIssueLink, type NewPullLink } from "./link-store.ts";
import { migrations } from "./migrations.ts";
import { sha } from "./pull-request-test-support.ts";
import { memoryDatabase } from "./test-connection.ts";
import { getWatch } from "./watch-state.ts";

const repository = { host: "github.com", owner: "acme", name: "widget" };
const checks = {
  summary: "none" as const,
  counts: { failed: 0, passed: 0, pending: 0, skipped: 0 },
  items: [],
  truncated: false,
};

function addSession(db: DatabaseSync, id: string) {
  db.exec(`INSERT OR IGNORE INTO projects (id,name,path) VALUES ('p','API','/api');
    INSERT INTO sessions (id,project_id,agent,title,state,created,last_activity,seq)
    VALUES ('${id}','p','fake','','idle',1,1,0)`);
}

function setup() {
  const db = memoryDatabase();
  addSession(db, "s");
  return { db, links: new LinkStore(db) };
}

function pull(number: number, fields: Partial<NewPullLink["pullRequest"]> = {}): NewPullLink {
  return {
    forge: "github",
    repository,
    linkedAt: number,
    pullRequest: {
      number,
      state: "open",
      title: "Title " + number,
      url: null,
      head: "h" + number,
      base: "main",
      headCommit: sha,
      linkedBy: "tool",
      checkedAt: 1,
      checks,
      ...fields,
    },
  };
}

const key = (number: number) => ({ forge: "github", repository, number });
const issue = (number: number): NewIssueLink => ({
  ...key(number),
  url: null,
  title: "Issue " + number,
  state: "open",
  linkedBy: "person",
  linkedAt: number,
  checkedAt: 1,
});

test("the previous reader can open a saved held check without a job", () => {
  const { links } = setup();
  const item = {
    name: "build",
    state: "failed" as const,
    url: null,
    result: "needs-action" as const,
  };
  links.savePull(
    "s",
    pull(1, {
      checks: {
        ...checks,
        summary: "failed",
        held: 1,
        counts: { ...checks.counts, failed: 1 },
        items: [{ ...item, approvalRun: "97" }],
      },
    }),
    "named",
  );
  const saved = links.pulls("s")[0]!.pullRequest;
  expect(saved.checks).toMatchObject({ held: 1, items: [{ approvalRun: "97" }] });
  const schema = pullRequestSchema.shape.checks;
  const { approvalRun: _approvalRun, ...fields } = schema.shape.items.element.shape;
  const previousItem = z
    .object(fields)
    .refine(({ run, job }) => (run === undefined) === (job === undefined));
  const previous = pullRequestSchema.extend({
    checks: schema.omit({ held: true }).extend({ items: z.array(previousItem).max(100) }),
  });
  const old = previous.parse(saved);
  expect(old.checks.items).toEqual([item]);
  expect(old.checks).not.toHaveProperty("held");
});

test("linking the same pull request again updates it, whatever the case of its repository", () => {
  const { links } = setup();
  const id = links.savePull("s", pull(1), "named");
  const again = {
    ...pull(1, { title: "New", linkedBy: "person" }),
    repository: { host: "GitHub.com", owner: "Acme", name: "Widget" },
    linkedAt: 9,
  };
  expect(links.savePull("s", again, "update")).toBe(id);
  expect(links.pulls("s")).toMatchObject([
    { id, linkedAt: 1, pullRequest: { title: "New", linkedBy: "tool" } },
  ]);
  expect(links.savePull("s", again, "named")).toBe(id);
  expect(links.pulls("s")).toMatchObject([{ linkedAt: 9, pullRequest: { linkedBy: "person" } }]);
});

test("a session holds 50 of each kind, and only a named one says that it is full", () => {
  const { links } = setup();
  for (let number = 1; number <= maxSessionLinks; number++) {
    links.savePull("s", pull(number), "found");
    links.saveIssue("s", issue(number), "found");
  }
  expect(links.savePull("s", pull(51), "found")).toBeUndefined();
  links.saveIssue("s", issue(51), "found");
  for (const save of [
    () => links.savePull("s", pull(51), "named"),
    () => links.saveIssue("s", issue(51), "named"),
  ])
    expect(save).toThrow(expect.objectContaining({ code: "limit_reached" }));
  expect(links.summaries("s").links).toEqual({ pulls: 50, issues: 50, state: "open" });
  expect(links.savePull("s", pull(50, { title: "Still updated" }), "named")).toBeDefined();
});

test("an unlinked item comes back only when it is named", () => {
  const { links } = setup();
  links.savePull("s", pull(1), "found");
  links.saveIssue("s", issue(2), "found");
  expect(links.remove("s", "pullRequest", key(1))).toBe(true);
  expect(links.remove("s", "issue", key(2))).toBe(true);
  expect(links.remove("s", "issue", key(2))).toBe(false);
  expect(links.summaries("s")).toEqual({ pullRequest: null });
  expect(links.open("s", "pullRequest", key(1))).toBe(false);
  expect(links.savePull("s", pull(1), "found")).toBeUndefined();
  links.saveIssue("s", issue(2), "found");
  expect(links.issues("s")).toEqual([]);
  links.saveIssue("s", issue(1), "found");
  expect(links.savePull("s", pull(1), "named")).toBeDefined();
  links.saveIssue("s", issue(2), "named");
  expect(links.summaries("s").links).toEqual({ pulls: 1, issues: 2, state: "open" });
  links.remove("s", "pullRequest", key(3));
  expect(links.savePull("s", pull(3), "found")).toBeDefined();
});

test("details stay when a reading lacks them, but not the merge state of an older head", () => {
  const { links } = setup();
  const details = { mergeable: "clean" as const, review: "approved" as const };
  links.savePull("s", { ...pull(1), details }, "named");
  links.savePull("s", pull(1), "update");
  expect(links.pull("s", key(1))?.details).toEqual(details);
  links.savePull("s", pull(1, { headCommit: "b".repeat(40) }), "update");
  expect(links.pull("s", key(1))?.details).toEqual({ ...details, mergeable: "unknown" });
});

test("only an open pull request is landing, whatever is stored", () => {
  const { links } = setup();
  const landing = () => links.summaries("s").pullRequest;
  links.savePull("s", { ...pull(1), details: { landing: true } }, "named");
  expect(landing()).toHaveProperty("landing", true);
  for (const state of ["draft", "merged", "closed"] as const) {
    links.savePull("s", pull(1, { state }), "update");
    expect(links.pull("s", key(1))?.details.landing).toBe(true);
    expect(landing()).toMatchObject({ state });
    expect(landing()).not.toHaveProperty("landing");
  }
  links.savePull("s", pull(1), "update");
  expect(landing()).toHaveProperty("landing", true);
});

test("landing stays without a new answer, also on a new head, until a reading says no", () => {
  const { links } = setup();
  const landing = () => links.summaries("s").pullRequest?.landing;
  const next = pull(1, { headCommit: "b".repeat(40) });
  links.savePull("s", { ...pull(1), details: { mergeable: "clean" } }, "named");
  expect(links.summaries("s").pullRequest).not.toHaveProperty("landing");
  links.savePull("s", { ...pull(1), details: { landing: true } }, "update");
  links.savePull("s", pull(1), "update");
  expect(landing()).toBe(true);
  links.savePull("s", next, "update");
  expect(landing()).toBe(true);
  expect(links.pull("s", key(1))?.details).toEqual({ mergeable: "unknown", landing: true });
  links.savePull("s", { ...next, details: { landing: false } }, "update");
  expect(links.summaries("s").pullRequest).not.toHaveProperty("landing");
});

test("only the main pull request says whether it is landing", () => {
  const { links } = setup();
  links.savePull("s", { ...pull(1), details: { landing: true } }, "named");
  links.savePull("s", { ...pull(2), details: { landing: false } }, "named");
  expect(links.summaries("s").pullRequest).toMatchObject({ number: 2 });
  expect(links.summaries("s").pullRequest).not.toHaveProperty("landing");
  links.setCheckout("s", { branch: "h1", forge: "github", repository });
  expect(links.summaries("s").pullRequest).toMatchObject({ number: 1, landing: true });
});

test("the migration keeps links, watches and what sessions were started from", () => {
  const db = new DatabaseSync(":memory:");
  const at = migrations.findIndex(
    ({ name }) => name === "keep several pull requests and issues for each session",
  );
  db.exec("PRAGMA foreign_keys = ON");
  for (const migration of migrations.slice(0, at)) migration.run(db);
  for (const id of ["s", "t", "u"]) addSession(db, id);
  const insert = db.prepare(`INSERT INTO session_pull_requests
    (session_id,forge,host,owner,name,number,title,state,head,base,head_commit,checks,linked_by,linked_at,checked_at)
    VALUES (?,'github','github.com','acme','widget',?,'Title','open','topic','main',?,?,'branch',5,6)`);
  insert.run("s", 42, sha, JSON.stringify(checks));
  insert.run("t", 43, sha, JSON.stringify(checks));
  const watch = { offset: 4, since: 1, wakes: 2, failed: ["a"], events: [] };
  const summary = { state: "on", wakes: 2 };
  db.prepare("INSERT INTO pull_request_watches(session,data,summary) VALUES ('t',?,?)").run(
    JSON.stringify(watch),
    JSON.stringify(summary),
  );
  db.exec(
    "INSERT INTO session_forge_items (session_id,kind,number,created) VALUES ('u','issue',9,3)",
  );
  migrations[at]!.run(db);
  expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  const links = new LinkStore(db);
  expect(links.main("s")).toMatchObject({
    linkedAt: 5,
    details: {},
    pullRequest: { number: 42, linkedBy: "branch", checkedAt: 6, headCommit: sha },
  });
  expect(links.summaries("s").pullRequest).toMatchObject({ number: 42, watch: null });
  expect(links.summaries("t")).toMatchObject({
    pullRequest: { number: 43, watch: summary },
    links: { pulls: 1, issues: 0, state: "open" },
  });
  expect(getWatch(db, links.main("t")!.id)).toEqual(watch);
  expect(links.startedFrom("u")).toEqual({ kind: "issue", number: 9, created: 3 });
  links.remove("t", "pullRequest", key(43));
  expect(db.prepare("SELECT * FROM pull_request_watches").all()).toEqual([]);
  db.close();
});

test("the directory can search all links, including a changed title", () => {
  const { links } = setup();
  links.savePull("s", pull(1), "named");
  links.savePull("s", pull(2), "named");
  links.saveIssue("s", issue(142), "named");
  links.savePull("s", pull(1, { title: "Refresh tokens" }), "update");
  expect(links.summaries("s").search?.links).toEqual(
    expect.arrayContaining([
      { number: 1, title: "Refresh tokens" },
      { number: 2, title: "Title 2" },
      { number: 142, title: "Issue 142" },
    ]),
  );
});
