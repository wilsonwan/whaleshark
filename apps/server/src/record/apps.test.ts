import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import type { Params, RecordEntry } from "@whaleshark/protocol";
import { AppEntries, maxEntriesPerHour } from "./apps.ts";
import { exportRecord } from "./export.ts";
import { Record } from "./record.ts";
import { readSpans, recordText } from "./test-reading.ts";

const uid = process.getuid!();
const session = "0b8e7f0a-6f3c-4c39-9d0e-3f1f6a1f5a11";
const trace = "4bf92f3577b34da6a3ce929d0e0e4736";
const parent = "00f067aa0ba902b7";
const hour = 3_600_000;
let dataDir: string;
let folder: string;
let now: number;
let record: Record;
let apps: AppEntries;

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "ws-apps-"));
  folder = join(dataDir, "record");
  now = Date.now();
  record = new Record({ now: () => now, steady: () => now });
  record.gather({ "service.name": "whaleshark-server", "service.version": "1.2.3" });
  record.useFolder({ dataDir, uid, log: () => {} });
  record.keep(true);
  apps = new AppEntries(record, () => now);
});
afterEach(async () => {
  await record.close();
  rmSync(dataDir, { recursive: true, force: true });
});

let count = 0;
const entry = (more: Partial<RecordEntry> = {}): RecordEntry => ({
  trace,
  span: (++count).toString(16).padStart(16, "0"),
  operation: "app_send",
  start: now - 1000,
  seconds: 0.5,
  ...more,
});
const add = (entries: RecordEntry[], theirs = now) =>
  apps.add({ now: theirs, entries } as Params<"record.add">, {
    "whaleshark.app": "whaleshark-android",
    "whaleshark.phone": true,
  });

test("what an app measured is written with the times of this computer's clock", async () => {
  const ahead = 90 * 60_000;
  add(
    [
      entry({ operation: "app_open_session", session, start: now + ahead - 2000 }),
      entry({ operation: "app_connect", throughHub: true, start: now + ahead - 1500 }),
      entry({ operation: "app_step", step: "reach", parent, error: "timeout", start: now }),
      entry({ cancelled: true, start: now + ahead - 10, seconds: 60 }),
    ],
    now + ahead,
  );
  await record.flushed();
  expect(readSpans(folder)).toMatchObject([
    {
      name: "app_open_session",
      trace,
      start: now - 2000,
      end: now - 1500,
      failed: false,
      attributes: {
        "gen_ai.conversation.id": session,
        "whaleshark.app": "whaleshark-android",
        "whaleshark.phone": true,
      },
    },
    { name: "app_connect", attributes: { "whaleshark.app.through_hub": true } },
    { name: "app_step reach", parent, failed: true, attributes: { "error.type": "timeout" } },
    { end: now, attributes: { "whaleshark.outcome": "cancelled" } },
  ]);
});

test("an app cannot write a text of its own", async () => {
  const mark = "zebrafish";
  add([
    entry({ operation: mark }),
    entry({ operation: "server_run" }),
    entry({ operation: "app_step", step: mark, error: mark, session: mark }),
    { ...entry(), [mark]: mark, name: mark } as RecordEntry,
  ]);
  await record.flushed();
  expect(recordText(folder)).not.toContain(mark);
  expect(readSpans(folder).map(({ name, attributes }) => [name, attributes["error.type"]])).toEqual(
    [
      ["app_step other", "_OTHER"],
      ["app_send", undefined],
    ],
  );
});

test("what is too old, too late or too much is left out", async () => {
  add([entry({ start: now + 5 }), entry({ start: now - 8 * 24 * hour }), entry()]);
  await record.flushed();
  expect(readSpans(folder)).toHaveLength(1);
  const many = Array.from({ length: maxEntriesPerHour }, () => entry());
  add(many);
  await record.flushed();
  expect(readSpans(folder)).toHaveLength(maxEntriesPerHour);
  now += hour;
  add([entry()]);
  await record.flushed();
  expect(readSpans(folder)).toHaveLength(maxEntriesPerHour + 1);
});

test("nothing is taken while the record is off", async () => {
  record.keep(false);
  add([entry()]);
  await record.flushed();
  expect(readdirSync(dataDir)).toEqual([]);
});

test("the export of too many hours covers fewer, and without a record there is none", async () => {
  add([
    ...Array.from({ length: 40 }, () => entry({ start: now - 20 * hour })),
    entry({ operation: "app_open_session" }),
  ]);
  await record.flushed();
  const whole = await exportRecord(dataDir, 24);
  expect(whole.hours).toBe(24);
  expect(whole.text.split("\n").filter((line) => line.includes("app_send"))).toHaveLength(40);
  const less = await exportRecord(dataDir, 24, 2000);
  expect(less.hours).toBeLessThan(20);
  expect(less.text).toContain("app_open_session");
  expect(less.text).not.toContain("app_send");
  record.keep(false);
  await record.flushed();
  await expect(exportRecord(dataDir, 24)).rejects.toMatchObject({ code: "not_found" });
}, 30_000);

test("an app reconnecting after deletion can send only new measurements", async () => {
  const old = entry({ start: now + hour - 1 });
  record.keep(false);
  await record.flushed();
  record.keep(true);
  now += 2000;
  const fresh = entry({ start: now + hour - 1000 });
  add([old, fresh], now + hour);
  await record.flushed();
  expect(readSpans(folder).map(({ span }) => span)).toEqual([fresh.span]);
});
