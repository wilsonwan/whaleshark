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
  type Result,
  type Webhook,
  type WebhookDelivery,
} from "@whaleshark/protocol";

import { inTransaction } from "../session-store.ts";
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
  return webhookSchema.parse({
    ...JSON.parse(String(row.definition)),
    ...(typeof row.grouping === "string" && { coalesce: JSON.parse(row.grouping) as unknown }),
    wrongSignatures: row.wrong,
  });
}

function readHeaders(value: SQLOutputValue | undefined) {
  return typeof value === "string"
    ? webhookMethods["webhooks.delivery"].result.shape.headers.parse(JSON.parse(value))
    : null;
}

function readDelivery(row: Record<string, SQLOutputValue>, extended: boolean) {
  const receipt = JSON.parse(String(row.receipt)) as Receipt & { outcome?: string };
  if (!extended || !row.extra || (receipt.outcome && receipt.outcome !== "filtered"))
    return deliverySchema.parse(receipt);
  return deliverySchema.parse({ ...receipt, ...JSON.parse(String(row.extra)) });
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
      CREATE TABLE IF NOT EXISTS webhook_grouping (
        hook TEXT PRIMARY KEY REFERENCES webhooks(id) ON DELETE CASCADE, grouping TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS webhook_windows (
        id TEXT PRIMARY KEY, hook TEXT NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE,
        version INTEGER NOT NULL, value TEXT NOT NULL, due INTEGER NOT NULL, job TEXT NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS webhook_due ON webhook_windows(due);
      CREATE TABLE IF NOT EXISTS webhook_details (
        id TEXT PRIMARY KEY REFERENCES webhook_history(id) ON DELETE CASCADE,
        headers TEXT, extra TEXT, prompt TEXT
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
      .prepare(
        "SELECT definition,wrong,grouping FROM webhooks LEFT JOIN webhook_grouping ON hook=id ORDER BY webhooks.rowid",
      )
      .all()
      .map(readHook);
  }
  find(id: string) {
    const row = this.#db
      .prepare(
        "SELECT definition,wrong,grouping FROM webhooks LEFT JOIN webhook_grouping ON hook=id WHERE id=?",
      )
      .get(id);
    if (row) return readHook(row);
  }
  save(hook: Webhook) {
    const { coalesce, ...definition } = hook;
    inTransaction(this.#db, () => {
      this.#db
        .prepare(`INSERT INTO webhooks(id,project,definition) VALUES(?,?,?)
    ON CONFLICT(id) DO UPDATE SET project=excluded.project,definition=excluded.definition`)
        .run(hook.id, hook.project, JSON.stringify({ ...definition, address: null }));
      if (coalesce)
        this.#db
          .prepare(
            "INSERT INTO webhook_grouping VALUES (?,?) ON CONFLICT(hook) DO UPDATE SET grouping=excluded.grouping",
          )
          .run(hook.id, JSON.stringify(coalesce));
      else this.#db.prepare("DELETE FROM webhook_grouping WHERE hook=?").run(hook.id);
      if (!hook.enabled) this.cancel(hook.id);
    });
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
      (SELECT count(*) FROM webhook_windows WHERE hook=?) +
      (SELECT count(*) FROM webhook_pending WHERE hook=?) +
      (SELECT count(*) FROM webhook_runs WHERE hook=? AND at>?) AS n`)
      .get(hook.id, hook.id, hook.id, now - hour);
    return Number(row?.n) >= hook.perHour;
  }
  started(delivery: WebhookDelivery, now: number, text: string) {
    this.#db
      .prepare(`INSERT INTO webhook_details(id,prompt)
        SELECT id,? FROM webhook_history WHERE id=?
        ON CONFLICT(id) DO UPDATE SET prompt=excluded.prompt`)
      .run(text, delivery.id);
    this.#db
      .prepare("INSERT INTO webhook_runs SELECT hook,? FROM webhook_pending WHERE id=?")
      .run(now, delivery.id);
    this.finish(delivery);
  }
  prune(now: number) {
    this.#db.prepare("DELETE FROM webhook_runs WHERE at<=?").run(now - hour);
    return this.#db.prepare("DELETE FROM webhook_history WHERE at<=?").run(now - lifetime).changes;
  }
  history(hook: string, extended: boolean) {
    return this.#db
      .prepare(`SELECT receipt,extra FROM webhook_history LEFT JOIN webhook_details USING(id)
      WHERE hook=? AND (json_extract(receipt,'$.outcome') IS NOT NULL OR (? AND extra IS NOT NULL))
      ORDER BY at DESC,webhook_history.rowid DESC`)
      .all(hook, Number(extended))
      .map((row) => readDelivery(row, extended));
  }
  detail(hook: string, id: string): Result<"webhooks.delivery"> | undefined {
    const row = this.#db
      .prepare(`SELECT receipt,extra,headers,body,prompt FROM webhook_history LEFT JOIN webhook_details USING(id)
      WHERE hook=? AND id=? AND (extra IS NOT NULL OR json_extract(receipt,'$.outcome') IS NOT NULL)`)
      .get(hook, id);
    if (!row) return;
    let body: string | null = null;
    if (row.body instanceof Uint8Array) {
      try {
        body = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(row.body);
      } catch {
        body = null;
      }
    }
    return {
      delivery: readDelivery(row, true),
      headers: readHeaders(row.headers),
      body,
      prompt: typeof row.prompt === "string" ? row.prompt : null,
    };
  }
  kept(hook: string, id: string) {
    const row = this.#db
      .prepare(
        "SELECT receipt,extra,body,headers FROM webhook_history LEFT JOIN webhook_details USING(id) WHERE hook=? AND id=? AND (extra IS NOT NULL OR json_extract(receipt,'$.outcome') IS NOT NULL)",
      )
      .get(hook, id);
    if (!(row?.body instanceof Uint8Array)) return;
    const receipt = readDelivery(row, true);
    if (receipt.outcome === "waiting") return;
    return {
      receipt,
      body: row.body,
      headers: readHeaders(row.headers),
    };
  }
  record(
    hook: string,
    receipt: WebhookDelivery | Receipt,
    body: Uint8Array,
    headers: Record<string, string> | null,
  ) {
    let base: Receipt = receipt;
    let extra: object | null = null;
    if ("outcome" in receipt) {
      if (receipt.outcome === "waiting") {
        const { outcome, dueAt, ...plain } = receipt;
        base = plain;
        extra = { outcome, dueAt };
      } else if (receipt.outcome === "filtered") {
        const { reason, ...plain } = receipt;
        base = plain;
        extra = { reason };
      }
    }
    this.#db
      .prepare("INSERT INTO webhook_history VALUES(?,?,?,?,?)")
      .run(receipt.id, hook, receipt.at, JSON.stringify(base), receipt.kept ? body : null);
    this.#db
      .prepare("INSERT INTO webhook_details(id,headers,extra) VALUES(?,?,?)")
      .run(receipt.id, headers && JSON.stringify(headers), extra && JSON.stringify(extra));
    this.#db
      .prepare(`DELETE FROM webhook_history WHERE rowid IN (
      SELECT rowid FROM webhook_history WHERE hook=? ORDER BY at DESC,rowid DESC LIMIT -1 OFFSET ?
    )`)
      .run(hook, maxWebhookDeliveries);
  }
  window(hook: Webhook, value: string, at: number) {
    return this.#db
      .prepare(
        "SELECT id,due FROM webhook_windows WHERE hook=? AND version=? AND value=? AND due>? ORDER BY due LIMIT 1",
      )
      .get(hook.id, hook.updatedAt, value, at);
  }
  queue(job: Job, group?: { value: string; due: number; previous?: string }) {
    const { deliveryId, id } = job.receipt;
    if (deliveryId)
      this.#db
        .prepare("INSERT OR IGNORE INTO webhook_seen VALUES(?,?)")
        .run(job.hook, fingerprint(deliveryId));
    if (!group) {
      this.#db
        .prepare("INSERT INTO webhook_pending(id,hook,job) VALUES(?,?,?)")
        .run(id, job.hook, JSON.stringify(job));
      return;
    }
    if (group.previous) {
      this.#db
        .prepare("UPDATE webhook_details SET extra=? WHERE id=?")
        .run(JSON.stringify({ outcome: "superseded", replacedBy: id }), group.previous);
      this.#db
        .prepare("UPDATE webhook_windows SET id=?,job=? WHERE id=?")
        .run(id, JSON.stringify(job), group.previous);
    } else
      this.#db
        .prepare("INSERT INTO webhook_windows VALUES (?,?,?,?,?,?)")
        .run(id, job.hook, job.version, group.value, group.due, JSON.stringify(job));
  }
  deadline() {
    const due = this.#db.prepare("SELECT min(due) AS due FROM webhook_windows").get()?.due;
    return typeof due === "number" ? due : undefined;
  }
  release(now: number) {
    const due = this.deadline();
    if (due === undefined || due > now) return;
    inTransaction(this.#db, () => {
      this.#db
        .prepare(
          "INSERT INTO webhook_pending(id,hook,job) SELECT id,hook,job FROM webhook_windows WHERE due<=? ORDER BY due,rowid",
        )
        .run(now);
      this.#db.prepare("DELETE FROM webhook_windows WHERE due<=?").run(now);
    });
  }
  pending(id: string) {
    return !!this.#db.prepare("SELECT 1 FROM webhook_pending WHERE id=?").get(id);
  }
  cancel(hook: string | null = null) {
    this.#db
      .prepare(
        "UPDATE webhook_details SET extra=NULL WHERE id IN (SELECT id FROM webhook_windows UNION SELECT id FROM webhook_pending) AND id IN (SELECT id FROM webhook_history WHERE ? IS NULL OR hook=?)",
      )
      .run(hook, hook);
    this.#db
      .prepare(`UPDATE webhook_history SET receipt=json_set(receipt,'$.outcome','off')
      WHERE (? IS NULL OR hook=?) AND id IN (SELECT id FROM webhook_pending UNION SELECT id FROM webhook_windows)`)
      .run(hook, hook);
    this.#db.prepare("DELETE FROM webhook_pending WHERE ? IS NULL OR hook=?").run(hook, hook);
    this.#db.prepare("DELETE FROM webhook_windows WHERE ? IS NULL OR hook=?").run(hook, hook);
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
    this.#db.prepare("UPDATE webhook_details SET extra=NULL WHERE id=?").run(delivery.id);
    this.#db
      .prepare("UPDATE webhook_history SET receipt=? WHERE id=?")
      .run(JSON.stringify(delivery), delivery.id);
  }
}
