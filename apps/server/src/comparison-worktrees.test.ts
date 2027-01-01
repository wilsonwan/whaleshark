import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { gitRunner } from "./git-run.ts";
import { commitAll, write, git } from "./git-test-support.ts";
import { randomUUID } from "node:crypto";
import { expect, test } from "vite-plus/test";
import { modelComparisonFeature } from "@whaleshark/protocol";
import {
  env,
  root,
  remoteWithClone,
  head,
  open,
  repo,
  rows,
  stopScenes,
  useWorktreeScene,
} from "./session-worktrees-test-support.ts";
import { testAdapter, TestClock } from "./test-sessions.ts";

useWorktreeScene();

test("negotiates before resolving a base and keeps three independent starts through recovery", async () => {
  const other = testAdapter("other").adapter;
  const scene = await open({ writer: other });
  const { project, db } = scene;
  const choices = [
    { agent: "test", model: "small" },
    { agent: "other", model: "small" },
    { agent: "test", model: "large" },
  ];
  const request = {
    project,
    choices,
    key: randomUUID(),
    text: "Count files",
    base: { kind: "current" as const },
  };
  await expect(scene.call("sessions.startComparison", request)).rejects.toMatchObject({
    code: "unsupported",
  });
  const features = [modelComparisonFeature];
  const missing = await scene.call(
    "sessions.startComparison",
    { ...request, key: randomUUID(), base: { kind: "local", branch: "missing" } },
    features,
  );
  expect(missing.results.map((r) => r.state)).toEqual(choices.map(() => "not-started"));
  expect(rows(scene, "worktrees")).toEqual([]);
  const answer = await scene.call("sessions.startComparison", request, features);
  expect(answer.results).toMatchObject(choices.map(() => ({ state: "started" })));
  const branches = new Set<string>();
  for (const result of answer.results) {
    if (result.state !== "started") throw new Error(result.error.message);
    const details = await scene.details(result.session);
    branches.add(details.branch);
    expect(head(details.folder)).toBe(head(repo));
    expect(
      db
        .prepare(
          "SELECT id, json_extract(body,'$.text') AS text FROM timeline_items WHERE session_id=? AND json_extract(body,'$.kind')='user'",
        )
        .all(result.session),
    ).toEqual([{ id: request.key, text: request.text }]);
  }
  expect(branches.size).toBe(3);
  await stopScenes();
  const again = await open({ db, writer: other });
  await again.recovered;
  expect(await again.call("sessions.startComparison", request, features)).toEqual(answer);
  expect(rows(again, "sessions")).toHaveLength(3);
  for (const [i, row] of answer.results.entries()) {
    if (row.state === "started")
      expect((await again.data(row.session)).comparison).toEqual({
        id: request.key,
        ...choices[i],
      });
  }
});

test("fetches once and holds the commit when the remote tracking branch moves during checkout", async () => {
  remoteWithClone();
  const pinned = head(repo);
  write(repo, "a.txt", "changed");
  commitAll(env, repo, "second");
  const moved = head(repo);
  const clock = new TestClock();
  const run = gitRunner({ clock, environment: async () => env });
  let fetches = 0;
  const scene = await open({
    clock,
    runGit(command) {
      if (command.args.includes("fetch")) fetches++;
      if (command.args.includes("worktree") && command.args.includes("add"))
        git(env, repo, "update-ref", "refs/remotes/origin/main", moved);
      return run(command);
    },
  });
  const base = { kind: "remote" as const, remote: "origin", branch: "main", fetch: true };
  const request = {
    project: scene.project,
    key: randomUUID(),
    base,
    text: "Count files",
    choices: ["small", "unknown", "large"].map((model) => ({ agent: "test", model })),
  };
  const { results } = await scene.call("sessions.startComparison", request, [
    modelComparisonFeature,
  ]);
  expect(results.map((row) => row.state)).toEqual(["started", "not-started", "started"]);
  expect(fetches).toBe(1);
  expect(head(repo, "origin/main")).toBe(moved);
  for (const row of results)
    if (row.state === "started") {
      const made = await scene.details(row.session);
      expect(made.base).toEqual({ given: base, commit: pinned });
      expect(head(made.folder)).toBe(pinned);
    }
});

test("rejects a plain folder and isolates a missing agent in a repository", async () => {
  const scene = await open();
  const folder = join(root, "plain");
  mkdirSync(folder);
  const plain = await scene.add(folder);
  const compare = (project: string) =>
    scene.call(
      "sessions.startComparison",
      {
        project,
        key: randomUUID(),
        base: { kind: "current" },
        text: "Write a plan",
        choices: [
          { agent: "test", model: "small" },
          { agent: "missing", model: "large" },
          { agent: "test", model: "large" },
        ],
      },
      [modelComparisonFeature],
    );
  const shared = await compare(plain);
  expect(shared.results.map((r) => r.state)).toEqual(["not-started", "not-started", "not-started"]);
  expect(rows(scene, "sessions")).toHaveLength(0);
  expect(rows(scene, "worktrees")).toHaveLength(0);
  const partial = await compare(scene.project);
  expect(partial.results.map((r) => r.state)).toEqual(["started", "not-started", "started"]);
  expect(rows(scene, "sessions")).toHaveLength(2);
});
