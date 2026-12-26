import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import { account, detail, issue, pull } from "./forge-read-test-support.ts";
import { token } from "./forge-test-support.ts";
import { none, prepare, pulls } from "./pull-request-test-support.ts";
import {
  addProject,
  connect,
  dataDir,
  refusal,
  start,
  stop,
  useSessionServers,
} from "./test-session-server.ts";

useSessionServers();
vi.setConfig({ testTimeout: 60000 });
const path = "{branch}/private-file";
const file = {
  filename: path,
  status: "added",
  additions: 1,
  deletions: 0,
  patch: "@@ -0,0 +1 @@\n+\t" + token,
};
const first = pulls + "/42/files?per_page=100&page=1";
const count = detail({ __typename: "PullRequest", number: 42, changedFiles: 3001 });

test("the three reads on detached HEAD share cached answers and leave the session directory alone", async () => {
  const { gh, env, run } = prepare();
  run("remote", "set-url", "origin", "https://example.org/ignore");
  run("remote", "set-url", "--push", "origin", "https://github.com/acme/widget.git");
  run("switch", "--detach");
  gh.answer(none, {
    user: account,
    ChangedFiles: count,
    StartItem: [detail(issue), detail(pull)],
    [first]: { json: [file, ...Array(99).fill({ ...file, filename: token })] },
    [pulls + "/42/files?per_page=100&page=2"]: { json: [{ ...file, filename: "next" }] },
  });
  const server = await start("sessions", env);
  const peer = await connect();
  const { client } = peer;
  const target = { project: await addProject(peer) };
  const params = { target, number: 42 };
  for (const call of [
    () => client.call("forge.fileDiff", { ...params, path: "x\0" }),
    () => client.call("forge.fileDiff", { ...params, path: token }),
    () => client.call("forge.startText", { ...params, kind: "issue", number: 0 }),
    () => client.call("forge.changedFiles", { ...params, number: 0 }),
  ])
    expect((await refusal(call())).code).toBe("invalid_params");
  for (const cursor of ["other", "x".repeat(512), "x".repeat(513), "", "a\0b"]) {
    expect(await refusal(client.call("forge.changedFiles", { ...params, cursor }))).toEqual({
      code: "invalid_params",
      message: "This list changed. Load it again from the start.",
    });
  }
  expect(gh.calls()).toEqual([]);
  const files = await client.call("forge.changedFiles", params);
  expect(files).toMatchObject({ items: [{ path }], filesCapped: true, unreadable: 99 });
  expect(files.next).toBeTruthy();
  expect(files.next).not.toBe("2");
  const next = await client.call("forge.changedFiles", { ...params, cursor: files.next! });
  expect(next.items[0]!.path).toBe("next");
  expect(gh.api()).toHaveLength(5);
  const diff = await client.call("forge.fileDiff", { ...params, path });
  expect(diff.diff.hunks![0]!.lines[0]!.text).toBe("\t***");
  const draft = await client.call("forge.startText", { ...params, kind: "issue" });
  expect(draft.text).toContain("Work on issue #42 of acme/widget.");
  const proposal = await client.call("forge.startText", { ...params, kind: "pullRequest" });
  expect(proposal.text).toContain("(topic into main).");
  expect(gh.api()).toHaveLength(10);
  expect(
    peer.events.some(
      (event) =>
        event.name === "directory.changed" &&
        event.data.entities.some(({ kind }) => kind === "session"),
    ),
  ).toBe(false);
  const second = await connect();
  expect(await second.client.call("forge.changedFiles", params)).toEqual(files);
  expect(await second.client.call("forge.fileDiff", { ...params, path })).toEqual(diff);
  expect(await second.client.call("forge.startText", { ...params, kind: "issue" })).toEqual(draft);
  expect(gh.api()).toHaveLength(10);
  await stop(server);
  const logs = server.stderr() + server.stdout();
  expect(logs).not.toContain(path);
  expect(JSON.stringify([files, diff, draft, proposal, gh.calls(), logs]).includes(token)).toBe(
    false,
  );
  for (const entry of readdirSync(dataDir, { recursive: true, withFileTypes: true })) {
    expect(entry.name.includes(token)).toBe(false);
    if (entry.isFile())
      expect(readFileSync(join(entry.parentPath, entry.name)).includes(token)).toBe(false);
  }
});

test("pull request starts match current fetch addresses even when the text is cached", async () => {
  const { gh, env, run } = prepare();
  run("remote", "set-url", "origin", "https://github.com/fork/widget.git");
  run("remote", "set-url", "--push", "origin", "git@github.com:acme/widget.git");
  gh.answer(none, { user: account, StartItem: detail(pull) });
  await start("sessions", env);
  const peer = await connect();
  const target = { project: await addProject(peer) };
  const repository = { forge: "github" as const, owner: "acme", name: "widget" };
  const params = { target, kind: "pullRequest" as const, number: 42 };
  const proposal = () => peer.client.call("forge.startText", { ...params, repository });
  const before = () => [
    run("remote", "-v"),
    run("for-each-ref"),
    run("status", "--porcelain"),
    run("worktree", "list"),
  ];
  const original = before();
  expect(await refusal(proposal())).toMatchObject({
    code: "no_remote",
    message: expect.stringContaining("acme/widget"),
  });
  expect(
    await refusal(
      peer.client.call("sessions.start", {
        project: target.project,
        agent: "fake",
        from: {
          kind: "pullRequest",
          number: 42,
          source: {
            owner: "acme",
            name: "widget",
            remote: "upstream",
            branch: "topic",
            base: "main",
          },
        },
        worktree: { base: { kind: "current" } },
      }),
    ),
  ).toMatchObject({ code: "no_remote", message: expect.stringContaining("acme/widget") });
  expect(before()).toEqual(original);
  expect(gh.calls()).toEqual([]);
  expect(await peer.client.call("forge.startText", params)).not.toHaveProperty("remote");
  run("remote", "add", "team", "https://github.com/ACME/Widget.git");
  expect((await proposal()).remote).toBe("team");
  run("remote", "remove", "origin");
  run("remote", "rename", "team", "upstream");
  for (const url of ["git@github.com:acme/widget.git", "ssh://git@github.com/acme/widget"]) {
    run("remote", "set-url", "upstream", url);
    expect((await proposal()).remote).toBe("upstream");
  }
  run("remote", "remove", "upstream");
  expect(await refusal(proposal())).toMatchObject({
    code: "no_remote",
    message: expect.stringContaining("acme/widget"),
  });
  expect(run("remote")).toBe("");
});
