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

test("refresh bypasses a page and a diff, then a rate limit blocks every read before a cache hit", async () => {
  const { gh, env } = prepare();
  gh.answer(
    {},
    { user: account, ChangedFiles: count, [first]: { json: [file] }, StartItem: detail(issue) },
  );
  await start("sessions", env);
  const peer = await connect();
  const params = { target: { project: await addProject(peer) }, number: 42 };
  const files = (refresh = false) => peer.client.call("forge.changedFiles", { ...params, refresh });
  const diff = (refresh = false) =>
    peer.client.call("forge.fileDiff", { ...params, path, refresh });
  const draft = () => peer.client.call("forge.startText", { ...params, kind: "issue" });
  expect((await files()).items).toHaveLength(1);
  expect((await diff()).shown).toBe(true);
  await draft();
  gh.answer(
    {},
    { user: account, ChangedFiles: count, [first]: { json: [{ ...file, patch: null }, file] } },
  );
  expect((await files(true)).items).toHaveLength(2);
  expect((await diff(true)).shown).toBe("unavailable");
  expect(gh.api().filter(({ args }) => args[1] === "user")).toHaveLength(3);
  gh.answer({ status: 403, headers: { "x-ratelimit-remaining": "0" }, code: 1 });
  expect(
    (await refusal(peer.client.call("forge.fileDiff", { ...params, path: "else" }))).code,
  ).toBe("forge_rate_limited");
  const before = gh.calls().length;
  for (const call of [files, diff, draft, () => files(true), () => diff(true)])
    expect((await refusal(call())).code).toBe("forge_rate_limited");
  expect(gh.calls()).toHaveLength(before);
});

test("a late diff and cached start text are replaced after an account switch", async () => {
  const { gh, env } = prepare();
  gh.answer(
    {},
    {
      user: [account, { json: { login: "brook" } }],
      StartItem: [detail(issue), detail({ ...issue, title: "New" })],
      [first]: [{ json: [file], wait: "file" }, { json: [{ ...file, patch: null }] }],
    },
  );
  await start("sessions", env);
  const peer = await connect();
  const other = await connect();
  const params = { target: { project: await addProject(peer) }, number: 42 };
  const draft = () => peer.client.call("forge.startText", { ...params, kind: "issue" });
  expect((await draft()).text).not.toContain("Title: New");
  const pending = peer.client.call("forge.fileDiff", { ...params, path });
  await gh.waitFor(3);
  await other.client.call("forge.account", { forge: "github", refresh: true });
  gh.release();
  expect((await pending).shown).toBe("unavailable");
  expect((await draft()).text).toContain("Title: New");
  expect(gh.api()).toHaveLength(6);
});
