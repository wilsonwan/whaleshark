import { mkdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { folderApprovalsFeature } from "@whaleshark/protocol";
import { memoryDatabase, setupConnection, setupHandlers } from "./test-connection.ts";
import { expect, test } from "vite-plus/test";
import { plainText, TextCleaner } from "./clean-text.ts";
import { FolderApprovals, type FolderRule } from "./folder-approvals.ts";
import { GivenSecrets } from "./given-secrets.ts";
import { setup, tick, projectId, refusalOf } from "./sessions-test-support.ts";
import { sender } from "./sessions.ts";
import { temporaryFolder } from "./test-support.ts";

const command = "npm test";
const rule: FolderRule = {
  key: command,
  words: "Exactly npm test",
  rule: { kind: "command", command, ordinaryArguments: false },
};
const details = {
  kind: "approval" as const,
  title: "shell",
  reason: null,
  subject: { kind: "command" as const, command },
  choices: [
    { id: "once", label: "Allow once", allows: true },
    { id: "deny", label: "Deny", allows: false },
  ],
};

test("a reopened store keeps only current grants active across clients, checkouts and projects", async () => {
  const temp = await temporaryFolder();
  const file = join(temp.path, "server.db");
  const path = join(temp.path, "site");
  mkdirSync(path);
  const scope = { path, project: "a", agent: "opencode" };
  let trusted = true;
  let time = 0;
  const open = (db: DatabaseSync) => new FolderApprovals(db, () => ++time);
  const offer = (store: FolderApprovals, target = scope) =>
    store.bind(target, plainText, () => trusted)?.(rule, details, () => true);
  let db = new DatabaseSync(file);
  try {
    const first = open(db);
    const a = offer(first)!;
    expect(a.allows()).toBe(false);
    a.save();
    offer(first)!.save();
    const [original] = first.list();
    expect(first.list()).toHaveLength(1);
    db.close();
    db = new DatabaseSync(file);
    const fresh = open(db);
    const live = offer(fresh)!;
    expect(live.allows()).toBe(true);
    expect(offer(fresh, { ...scope, agent: "other" })?.allows()).toBe(false);
    const other = { ...scope, project: "b" };
    expect(offer(fresh, other)?.allows()).toBe(false);
    offer(fresh, other)!.save();
    expect(fresh.list().map((row) => row.project)).toEqual(["b", "a"]);
    trusted = false;
    expect(live.allows()).toBe(false);
    expect(offer(fresh)).toBeUndefined();
    trusted = true;
    const second = open(db);
    second.revoke(second.list("a").map((row) => row.id));
    expect(live.allows()).toBe(false);
    expect(fresh.list()).toEqual(second.list("b"));
    offer(fresh)!.save();
    second.revoke([original.id, original.id]);
    expect(fresh.list("a")[0].id).not.toBe(original.id);
    expect(db.prepare("SELECT count(*) AS n FROM folder_approvals").get()?.n).toBe(3);
    renameSync(path, join(temp.path, "previous"));
    mkdirSync(path);
    expect(live.valid()).toBe(false);
    expect(offer(fresh)?.allows()).toBe(false);
  } finally {
    db.close();
    await temp.remove();
  }
});

test("a newly hidden value or credential cannot be persisted", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const store = new FolderApprovals(db, () => 1);
    const secrets = new GivenSecrets();
    const offer = store.bind(
      { path: process.cwd(), project: "a", agent: "opencode" },
      new TextCleaner(secrets),
      () => true,
    )!;
    const initial = offer(rule, details, () => true)!;
    secrets.add(1, "npm test");
    initial.save();
    expect(offer(rule, details, () => true)).toBeUndefined();
    secrets.forget(1);
    for (const words of ["--password=example", "Bearer example", "[hidden]", "x".repeat(101)]) {
      expect(offer({ ...rule, words }, details, () => true)).toBeUndefined();
    }
    expect(store.list()).toEqual([]);
  } finally {
    db.close();
  }
});

test("connections sharing a server negotiate permission to list and revoke separately", async () => {
  const db = memoryDatabase();
  const stops: Array<() => Promise<void>> = [];
  const handlers = setupHandlers({ db, onStop: (stop) => stops.push(stop) });
  const older = setupConnection({ handlers });
  const phone = setupConnection({ handlers });
  const desktop = setupConnection({ handlers });
  try {
    const store = new FolderApprovals(db, () => 1);
    const scope = { path: process.cwd(), project: "p", agent: "opencode" };
    const offer = store.bind(scope, plainText, () => true)!;
    offer(rule, details, () => true)!.save();
    const [grant] = store.list();
    older.hello();
    phone.hello([folderApprovalsFeature]);
    desktop.hello([folderApprovalsFeature]);
    older.request(1, "folderApprovals.list", {});
    older.request(2, "folderApprovals.revoke", { ids: [grant.id] });
    for (const id of [1, 2])
      expect(await older.reply(id)).toMatchObject({ error: { code: "unsupported" } });
    phone.request(1, "folderApprovals.list", { project: "p" });
    expect(await phone.reply(1)).toMatchObject({ result: { approvals: [grant] } });
    desktop.request(1, "folderApprovals.revoke", { ids: [grant.id] });
    expect(await desktop.reply(1)).toMatchObject({ result: {} });
    phone.request(2, "folderApprovals.list", {});
    expect(await phone.reply(2)).toMatchObject({ result: { approvals: [] } });
  } finally {
    for (const client of [older, phone, desktop]) client.connection.closed();
    for (const stop of stops) await stop();
    db.close();
  }
});

test("only the person on a current connection can choose a live folder offer", async () => {
  const db = memoryDatabase();
  db.prepare("INSERT INTO projects (id, name, path, trust) VALUES (?, ?, ?, ?)").run(
    projectId,
    "site",
    process.cwd(),
    "trusted",
  );
  const app = setup({ db, agent: "opencode", defaultMode: "ask" });
  try {
    const session = await app.running();
    const offer = app.last().options.offerFolder!;
    let eligible = true;
    const folder = offer(rule, details, () => eligible)!;
    const prompt = { ...details, folderChoice: folder.choice };
    const answer = { kind: "approval" as const, choice: "allow-folder" };
    const current = () => app.directory.get("session", session)!.data.request!.id;
    app.report({ type: "request", key: "first", details: prompt, folderEligible: folder.valid });
    const params = { session, request: current(), answer };
    expect(refusalOf(() => app.sessions.answer(params)).code).toBe("not_allowed");
    const agent = { ...params, [sender]: { session, signal: new AbortController().signal } };
    expect(refusalOf(() => app.sessions.answer(agent, true)).code).toBe("not_allowed");
    eligible = false;
    expect(refusalOf(() => app.sessions.answer(params, true)).code).toBe("not_allowed");
    eligible = true;
    app.sessions.answer(params, true);
    await tick();
    expect(app.last().answers).toEqual([{ key: "first", answer }]);
    expect(app.items(session)).toContainEqual(
      expect.objectContaining({
        kind: "request",
        outcome: "answered",
        choice: { label: "Allow in this folder", allows: true },
      }),
    );
    app.report({ type: "request", key: "second", details: prompt });
    expect(refusalOf(() => app.sessions.answer(params, true)).code).toBe("request_closed");
    expect(refusalOf(() => app.sessions.answer({ ...params, request: current() }, true)).code).toBe(
      "not_allowed",
    );
    expect(app.sessions.folderApprovals.list()).toEqual([]);
  } finally {
    await app.sessions.close();
    db.close();
  }
});
