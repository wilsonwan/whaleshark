import { createHash } from "node:crypto";
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";
import {
  deliverySchema,
  maxWebhookDeliveries,
  webhookDays,
  webhookPort,
  webhookMethods,
  webhookSchema,
  type ParsedParams,
  type Webhook,
  type WebhookDelivery,
} from "@whaleshark/protocol";

import type { OutsideChoice } from "../guests/way/store.ts";

export type Switch = ParsedParams<"webhooks.set">;
export type Receipt = Pick<
  WebhookDelivery,
  "id" | "at" | "deliveryId" | "event" | "bytes" | "kept"
>;
export interface Job {
  hook: string;
  receipt: Receipt;
  version: number;
  text: string;
  session?: string;
}

const hour = 3600_000;
const lifetime = webhookDays * 24 * hour;

function fingerprint(id: string) {
  return createHash("sha256").update(id).digest();
}

function readHook(row: Record<string, SQLOutputValue>) {
  return webhookSchema.parse({ ...JSON.parse(String(row.definition)), wrongSignatures: row.wrong });
}

export class Store {
  #db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.#db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS webhook_switch (singleton INTEGER PRIMARY KEY CHECK(singleton=1), setting TEXT NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS webhook_sign_in (singleton INTEGER PRIMARY KEY CHECK(singleton=1)) STRICT;
      CREATE TABLE IF NOT EXISTS webhooks (
        id TEXT PRIMARY KEY, project TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        definition TEXT NOT NULL, wrong INTEGER NOT NULL DEFAULT 0
      ) STRICT;
      CREATE TABLE IF NOT EXISTS webhook_history (
        id TEXT PRIMARY KEY, hook TEXT NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE,
        at INTEGER NOT NULL, receipt TEXT NOT NULL, body BLOB
      ) STRICT;
      CREATE INDEX IF NOT EXISTS webhook_recent ON webhook_history(hook,at);
      CREATE TABLE IF NOT EXISTS webhook_seen (
        hook TEXT NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE, digest BLOB NOT NULL,
        PRIMARY KEY(hook,digest)
      ) STRICT, WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS webhook_runs (
        hook TEXT NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE, at INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS webhook_pending (
        id TEXT PRIMARY KEY, hook TEXT NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE,
        job TEXT NOT NULL, session TEXT
      ) STRICT;
    `);
  }

  removeForgotten() {
    this.#db
      .prepare(
        "DELETE FROM webhooks WHERE project IN (SELECT id FROM projects WHERE removed_at IS NOT NULL)",
      )
      .run();
  }
  deferSignIn(defer: boolean) {
    this.#db.exec(
      defer ? "INSERT OR IGNORE INTO webhook_sign_in VALUES(1)" : "DELETE FROM webhook_sign_in",
    );
  }
  signInPending() {
    return !!this.#db.prepare("SELECT 1 FROM webhook_sign_in").get();
  }
  get choice(): OutsideChoice {
    const { to, name } = this.setting();
    return { to, name: name ?? null, port: webhookPort, isLeaving: false };
  }
  change(values: Partial<OutsideChoice>) {
    const { to, name } = { ...this.choice, ...values };
    this.set({ on: true, to, ...(to !== "here" && name && { name }) });
  }
  setting(): Switch {
    const row = this.#db.prepare("SELECT setting FROM webhook_switch").get();
    return row
      ? webhookMethods["webhooks.set"].params.parse(JSON.parse(String(row.setting)))
      : { on: false, to: "here" };
  }
  set(value: Switch) {
    this.#db
      .prepare("INSERT OR REPLACE INTO webhook_switch VALUES (1,?)")
      .run(JSON.stringify(value));
  }
  list() {
    return this.#db
      .prepare("SELECT definition,wrong FROM webhooks ORDER BY rowid")
      .all()
      .map(readHook);
  }
  find(id: string) {
    const row = this.#db.prepare("SELECT definition,wrong FROM webhooks WHERE id=?").get(id);
    if (row) return readHook(row);
  }
  save(hook: Webhook) {
    this.#db
      .prepare(`INSERT INTO webhooks(id,project,definition) VALUES(?,?,?)
    ON CONFLICT(id) DO UPDATE SET project=excluded.project,definition=excluded.definition`)
      .run(hook.id, hook.project, JSON.stringify({ ...hook, address: null }));
  }
  delete(id: string) {
    this.#db.prepare("DELETE FROM webhooks WHERE id=?").run(id);
  }
  wrong(id: string) {
    this.#db.prepare("UPDATE webhooks SET wrong=wrong+1 WHERE id=?").run(id);
  }
  seen(hook: string, id: string) {
    return !!this.#db
      .prepare("SELECT 1 FROM webhook_seen WHERE hook=? AND digest=?")
      .get(hook, fingerprint(id));
  }
  atLimit(hook: Webhook, now: number) {
    const row = this.#db
      .prepare(`SELECT
      (SELECT count(*) FROM webhook_pending WHERE hook=?) +
      (SELECT count(*) FROM webhook_runs WHERE hook=? AND at>?) AS n`)
      .get(hook.id, hook.id, now - hour);
    return Number(row?.n) >= hook.perHour;
  }
  started(delivery: WebhookDelivery, now: number) {
    this.#db
      .prepare("INSERT INTO webhook_runs SELECT hook,? FROM webhook_pending WHERE id=?")
      .run(now, delivery.id);
    this.finish(delivery);
  }
  prune(now: number) {
    this.#db.prepare("DELETE FROM webhook_runs WHERE at<=?").run(now - hour);
    return this.#db.prepare("DELETE FROM webhook_history WHERE at<=?").run(now - lifetime).changes;
  }
  history(hook: string) {
    return this.#db
      .prepare(
        "SELECT receipt FROM webhook_history WHERE hook=? AND json_extract(receipt,'$.outcome') IS NOT NULL ORDER BY at DESC,rowid DESC",
      )
      .all(hook)
      .map((row) => deliverySchema.parse(JSON.parse(String(row.receipt))));
  }
  kept(hook: string, id: string) {
    const row = this.#db
      .prepare(
        "SELECT receipt,body FROM webhook_history WHERE hook=? AND id=? AND json_extract(receipt,'$.outcome') IS NOT NULL",
      )
      .get(hook, id);
    if (row?.body instanceof Uint8Array)
      return { receipt: deliverySchema.parse(JSON.parse(String(row.receipt))), body: row.body };
  }
  record(hook: string, receipt: WebhookDelivery | Receipt, body: Uint8Array) {
    this.#db
      .prepare("INSERT INTO webhook_history VALUES(?,?,?,?,?)")
      .run(receipt.id, hook, receipt.at, JSON.stringify(receipt), receipt.kept ? body : null);
    this.#db
      .prepare(`DELETE FROM webhook_history WHERE rowid IN (
      SELECT rowid FROM webhook_history WHERE hook=? ORDER BY at DESC,rowid DESC LIMIT -1 OFFSET ?
    )`)
      .run(hook, maxWebhookDeliveries);
  }
  queue(job: Job) {
    const { deliveryId } = job.receipt;
    if (deliveryId)
      this.#db
        .prepare("INSERT OR IGNORE INTO webhook_seen VALUES(?,?)")
        .run(job.hook, fingerprint(deliveryId));
    this.#db
      .prepare("INSERT INTO webhook_pending(id,hook,job) VALUES(?,?,?)")
      .run(job.receipt.id, job.hook, JSON.stringify(job));
  }
  pending(id: string) {
    return !!this.#db.prepare("SELECT 1 FROM webhook_pending WHERE id=?").get(id);
  }
  cancel() {
    this.#db.exec(`UPDATE webhook_history SET receipt=json_set(receipt,'$.outcome','off')
      WHERE id IN (SELECT id FROM webhook_pending);
      DELETE FROM webhook_pending`);
  }
  next(): Job | undefined {
    const row = this.#db
      .prepare("SELECT job,session FROM webhook_pending ORDER BY rowid LIMIT 1")
      .get();
    if (row)
      return {
        ...(JSON.parse(String(row.job)) as Job),
        session: typeof row.session === "string" ? row.session : undefined,
      };
  }
  created(id: string, session: string) {
    this.#db.prepare("UPDATE webhook_pending SET session=? WHERE id=?").run(session, id);
  }
  finish(delivery: WebhookDelivery) {
    if (!this.#db.prepare("DELETE FROM webhook_pending WHERE id=?").run(delivery.id).changes)
      return;
    this.#db
      .prepare("UPDATE webhook_history SET receipt=? WHERE id=?")
      .run(JSON.stringify(delivery), delivery.id);
  }
}
