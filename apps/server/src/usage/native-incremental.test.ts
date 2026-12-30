import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  statSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { zstdCompressSync } from "node:zlib";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { NativeHistory } from "./native.ts";
import { savedPlaces, saveWork, type SavingAgent } from "./test-saved-work.ts";

const at = Date.now() - 60_000;
let home: string;
let reader: NativeHistory;
let allowed: SavingAgent;
let seed: number;

function random(limit: number) {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed % limit;
}

function start() {
  const dataDir = join(home, "data");
  mkdirSync(dataDir, { recursive: true });
  reader = new NativeHistory(home, {}, undefined, (agent) => agent === allowed, {
    dataDir,
    uid: statSync(home).uid,
  });
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "growing-log-"));
  seed = 1001;
});

afterEach(() => {
  reader.close();
  rmSync(home, { recursive: true, force: true });
});

async function compare(step: string, restart = false) {
  if (restart) {
    reader.close();
    start();
  }
  const fresh = new NativeHistory(home, {}, undefined, (agent) => agent === allowed);
  try {
    await reader.refresh();
    await fresh.refresh();
    expect(reader.rows, step).toEqual(fresh.rows);
  } finally {
    fresh.close();
  }
}

function line(n: number, row: object) {
  return JSON.stringify({ timestamp: new Date(at + n).toISOString(), ...row }) + "\n";
}

function answer(n: number) {
  const id = "answer-" + n;
  switch (allowed) {
    case "codex":
      return line(n, {
        type: "event_msg",
        payload: {
          type: "token_count",
          info: {
            total_token_usage: { total_tokens: 10 * n },
            last_token_usage: { input_tokens: n + 3, cached_input_tokens: 2, output_tokens: n },
          },
        },
      });
    case "claudecode":
      return line(n, {
        type: "assistant",
        cwd: "/例/🐋",
        message: { id, model: "m", usage: { input_tokens: n, output_tokens: 3 } },
      });
    case "copilot":
      return line(n, {
        type: "session.shutdown",
        data: {
          modelMetrics: { m: { usage: { inputTokens: n } }, other: { usage: { outputTokens: 2 } } },
        },
      });
    case "pi":
      return line(n, {
        type: "message",
        id,
        message: {
          role: "assistant",
          model: "m",
          usage: { input: n, output: 2, cacheWrite: 3, cost: { total: 0.125 } },
        },
      });
    case "grok":
      return line(n, { id, modelId: "m", usage: { inputTokens: n, outputTokens: n + 1 } });
    default:
      throw new Error("Not a log");
  }
}

function header(session: string) {
  const cwd = "/例/🐋";
  switch (allowed) {
    case "codex":
      return (
        line(0, { type: "session_meta", payload: { id: session, cwd } }) +
        line(0, { type: "turn_context", payload: { model: "latest" } })
      );
    case "claudecode":
      return line(0, { type: "assistant", sessionId: session, cwd, message: { usage: {} } });
    case "copilot":
      return line(0, { type: "session.start", data: { sessionId: session, context: { cwd } } });
    case "pi":
      return line(0, { type: "session", id: session, cwd });
    case "grok":
      return line(0, { session_id: session, other: cwd, usage: {} });
    default:
      throw new Error("Not a log");
  }
}

test.each(["codex", "claudecode", "copilot", "pi", "grok", "compressed"] as const)(
  "%s gives the same rows from saved positions and from the beginning after each edit",
  async (kind) => {
    const compressed = kind === "compressed";
    allowed = compressed ? "codex" : kind;
    start();
    let path = join(home, savedPlaces[allowed]) + (compressed ? ".zst" : "");
    mkdirSync(dirname(path), { recursive: true });
    let content = Buffer.alloc(0);
    function append(chunk: Uint8Array) {
      content = Buffer.concat([content, chunk]);
      if (compressed) writeFileSync(path, zstdCompressSync(content));
      else appendFileSync(path, chunk);
    }
    const first = Buffer.from(header("tide") + answer(1));
    const cut = first.indexOf("🐋") + 2;
    append(first.subarray(0, cut));
    await compare("inside a character");
    expect(reader.rows).toEqual([]);
    append(first.subarray(cut, first.length - 2));
    await compare("before the last brace", true);
    expect(reader.rows).toEqual([]);
    append(first.subarray(-2, -1));
    await compare("valid last line without newline");
    expect(reader.rows[0]?.session).toBe("tide");
    append(Buffer.from("\n"));
    await compare("newline", true);
    expect(reader.rows).toHaveLength(kind === "copilot" ? 2 : 1);

    const extra = Buffer.from(
      answer(1) +
        "invalid\n" +
        answer(2) +
        answer(3) +
        header("wave") +
        answer(4) +
        answer(2) +
        answer(5) +
        "🌊\n" +
        answer(6),
    );
    for (let offset = 0; offset < extra.length;) {
      const length = 1 + random(183);
      append(extra.subarray(offset, offset + length));
      offset += length;
      await compare("byte " + offset, random(3) === 0);
    }
    expect(reader.rows.some((row) => row.session === "wave")).toBe(true);

    const moved = join(
      dirname(path),
      "moved",
      kind === "copilot" ? "events.jsonl" : "other.jsonl" + (compressed ? ".zst" : ""),
    );
    mkdirSync(dirname(moved), { recursive: true });
    renameSync(path, moved);
    path = moved;
    await compare("moved into another folder", true);
    content = content.subarray(0, random(first.length));
    if (compressed) writeFileSync(path, zstdCompressSync(content));
    else truncateSync(path, content.length);
    await compare("cut", true);
    append(Buffer.from("\n" + header("new") + answer(7)));
    await compare("regrown");
    const replacement = Buffer.from(header("replacement") + answer(8) + answer(9));
    writeFileSync(path + ".next", compressed ? zstdCompressSync(replacement) : replacement);
    renameSync(path + ".next", path);
    await compare("another inode", true);
    expect(reader.rows.every((row) => row.session === "replacement")).toBe(true);
    rmSync(path);
    await compare("removed", true);
    expect(reader.rows).toEqual([]);
  },
);

test.each(["opencode", "antigravity"] as const)(
  "%s follows database and write-ahead log changes across restarts",
  async (agent) => {
    allowed = agent;
    start();
    saveWork(home, at, [agent]);
    const path = join(home, savedPlaces[agent]);
    await compare("initial");
    const db = new DatabaseSync(path);
    try {
      db.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0");
      for (let n = 1; n <= 6; n++) {
        const input = 20 + random(100);
        if (agent === "opencode") {
          db.prepare("UPDATE session_message SET data = ?").run(
            JSON.stringify({
              model: { id: "y", providerID: "q" },
              tokens: { input, output: n, reasoning: 4, cache: { write: 3 } },
            }),
          );
        } else {
          const bytes = db.prepare("SELECT metadata FROM steps").get()?.metadata as Uint8Array;
          bytes[11] = input;
          db.prepare("UPDATE steps SET metadata = ?").run(bytes);
        }
        await compare("write " + n, n % 2 === 0);
        expect(reader.rows).toMatchObject([{ input }]);
      }
    } finally {
      db.close();
    }
    await compare("checkpoint", true);
    truncateSync(path);
    await compare("empty database", true);
    expect(reader.rows).toEqual([]);
    renameSync(path, path + ".old");
    saveWork(home, at + 10000, [agent]);
    await compare("new database", true);
    expect(reader.rows[0]?.at).toBeGreaterThan(at + 9000);
    if (agent === "antigravity") {
      const nested = join(dirname(path), "moved");
      mkdirSync(nested);
      renameSync(path, join(nested, "new.db"));
      await compare("moved database", true);
      expect(reader.rows[0]?.session).toBe("new");
    }
  },
);

test("the older message tables also restore and follow new assistant messages", async () => {
  allowed = "opencode";
  start();
  const path = join(home, savedPlaces.opencode);
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  try {
    db.exec(`CREATE TABLE session(id,directory);
      CREATE TABLE message(id,session_id,time_created,data);
      INSERT INTO session VALUES('old','/harbour')`);
    const insert = db.prepare("INSERT INTO message VALUES(?, 'old', ?, ?)");
    const data = (role: string, input: number) =>
      JSON.stringify({ role, providerID: "a", modelID: "b", tokens: { input } });
    insert.run("a", at, data("assistant", 3));
    insert.run("b", at, data("user", 20));
    await compare("earlier format");
    expect(reader.rows).toMatchObject([{ cwd: "/harbour", input: 3, model: "a/b" }]);
    await compare("saved earlier format", true);
    insert.run("c", at + 1000, data("assistant", 5));
    await compare("new message", true);
    expect(reader.rows.map(({ input }) => input)).toEqual([3, 5]);
  } finally {
    db.close();
  }
});
