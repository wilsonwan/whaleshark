import { DatabaseSync } from "node:sqlite";
import { openCodeModelId } from "../opencode-models.ts";
import { count, dollars, fields, speedOf, UsageLog } from "./native-log.ts";

function openCode(db: DatabaseSync, log: UsageLog, since: number) {
  const modern = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='session_message'")
    .get();
  const query = modern
    ? "SELECT m.id,m.session_id,m.time_created,m.data,s.directory FROM session_message m JOIN session_v2 s ON s.id=m.session_id WHERE m.type='assistant' AND m.time_created>=?"
    : "SELECT m.id,m.session_id,m.time_created,m.data,s.directory FROM message m JOIN session s ON s.id=m.session_id WHERE m.time_created>=?";
  for (const row of db.prepare(query).iterate(since)) {
    if (typeof row.data !== "string" || typeof row.session_id !== "string") continue;
    let data;
    try {
      data = fields(JSON.parse(row.data));
    } catch {
      continue;
    }
    if (!modern && data.role !== "assistant") continue;
    const tokens = fields(data.tokens),
      cache = fields(tokens.cache);
    log.session = row.session_id;
    log.cwd = typeof row.directory === "string" ? row.directory : "";
    log.add(
      row.id,
      count(row.time_created),
      openCodeModelId(data.model ?? { providerID: data.providerID, id: data.modelID }),
      count(tokens.input),
      count(tokens.output) + count(tokens.reasoning),
      count(cache.read),
      count(cache.write),
      dollars(data.cost),
      speedOf(tokens) ?? speedOf(data),
    );
  }
}

// Antigravity stores generation and step metadata as protobuf messages.
function metadata(value: unknown) {
  const result = new Map<number, number | Uint8Array>();
  if (!(value instanceof Uint8Array)) return result;
  const bytes = value;
  let i = 0;
  function integer() {
    let n = 0;
    for (let shift = 0; shift < 70 && i < bytes.length; shift += 7) {
      const byte = bytes[i++]!;
      n += (byte & 127) * 2 ** shift;
      if (byte < 128) return n;
    }
    throw new Error("Invalid metadata");
  }
  while (i < bytes.length) {
    const tag = integer(),
      field = Math.floor(tag / 8);
    switch (tag % 8) {
      case 0:
        result.set(field, integer());
        break;
      case 1:
        i += 8;
        break;
      case 2: {
        const length = integer();
        if (length > bytes.length - i) throw new Error("Incomplete metadata");
        result.set(field, bytes.subarray(i, i + length));
        i += length;
        break;
      }
      case 5:
        i += 4;
        break;
      default:
        throw new Error("Unsupported metadata");
    }
  }
  return result;
}
function antigravity(db: DatabaseSync, log: UsageLog) {
  const models = new Map<string, string>();
  for (const row of db.prepare("SELECT data FROM gen_metadata").iterate()) {
    try {
      const generation = metadata(metadata(row.data).get(1));
      const id = metadata(generation.get(4)).get(7),
        name = generation.get(19);
      if (id instanceof Uint8Array && name instanceof Uint8Array)
        models.set(Buffer.from(id).toString(), Buffer.from(name).toString());
    } catch {
      continue;
    }
  }
  for (const row of db.prepare("SELECT idx,metadata FROM steps").iterate()) {
    try {
      const step = metadata(row.metadata),
        tokens = metadata(step.get(9));
      const time = metadata(step.get(1)),
        request = tokens.get(7);
      const id =
        request instanceof Uint8Array
          ? Buffer.from(request).toString()
          : log.session + ":" + row.idx;
      log.add(
        id,
        count(time.get(1)) * 1000 + Math.floor(count(time.get(2)) / 1e6),
        models.get(id),
        count(tokens.get(2)),
        count(tokens.get(3)),
        count(tokens.get(5)),
        count(tokens.get(4)),
      );
    } catch {
      continue;
    }
  }
}
export function readDatabase(path: string, log: UsageLog, since: number) {
  const db = new DatabaseSync(path, { readOnly: true, allowExtension: false });
  try {
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN");
    if (log.agent === "opencode") openCode(db, log, since);
    else antigravity(db, log);
  } finally {
    db.close();
  }
}
