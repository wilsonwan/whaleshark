import {
  appendFileSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { zstdCompressSync } from "node:zlib";
import { expect, test, vi } from "vite-plus/test";
import { usageReportResultSchema } from "@whaleshark/protocol";
import { deleteSessionRecords } from "../project-records.ts";
import { PointStore } from "../going-back/store.ts";
import { SessionStore } from "../session-store.ts";
import { memoryDatabase } from "../test-connection.ts";
import { TestClock } from "../test-sessions.ts";
import { UsageHistory } from "./history.ts";
import { NativeHistory } from "./native.ts";
import { usageReport } from "./report.ts";

function fixture() {
  const home = mkdtempSync(join(tmpdir(), "usage-"));
  function file(name: string) {
    const path = join(home, name);
    mkdirSync(dirname(path), { recursive: true });
    return path;
  }
  return {
    native: new NativeHistory(home, {}),
    file,
    clear: () => rmSync(home, { recursive: true, force: true }),
  };
}
const at = Date.now() - 10000;
const timestamp = new Date(at).toISOString();
function line(data: object) {
  return JSON.stringify({ timestamp, ...data }) + "\n";
}
test("machine history deduplicates requests and managed sessions, refreshes changed files and respects filters", async () => {
  const { native, file, clear } = fixture();
  const db = memoryDatabase();
  try {
    const history = new UsageHistory(db, new TestClock(), () => {
      throw new Error("unexpected failure");
    });
    history.native = native;
    db.exec(`INSERT INTO projects(id,name,path) VALUES ('p','Example','/example');
 INSERT INTO sessions(id,project_id,agent,title,state,created,last_activity,seq,agent_reference) VALUES ('s','p','claudecode','Test','done',1,1,1,'owned');
 INSERT INTO usage(session_id,project_id,agent,turn_seq,at,model,input,output,cache_read,cache_write) VALUES ('s','p','claudecode',1,${at},'m',3,2,0,0)`);
    const path = file(".claude/projects/x/log.jsonl");
    const claude = (sessionId: string, id: string) =>
      line({
        type: "assistant",
        sessionId,
        cwd: "/example",
        message: {
          id,
          model: "m",
          usage: { input_tokens: 7, output_tokens: 2, cache_creation_input_tokens: 4 },
        },
      });
    writeFileSync(
      path,
      claude("owned", "a") + claude("outside", "b") + "bad line\n" + claude("outside", "b"),
    );
    const codex = file(".codex/sessions/d/rollout.jsonl.zst");
    const call = line({
      type: "event_msg",
      payload: {
        type: "token_count",
        info: {
          total_token_usage: { total_tokens: 12 },
          last_token_usage: { input_tokens: 10, cached_input_tokens: 6, output_tokens: 2 },
        },
      },
    });
    writeFileSync(
      codex,
      zstdCompressSync(
        line({ type: "session_meta", payload: { id: "thread", cwd: "/other" } }) +
          line({ type: "turn_context", payload: { model: "model" } }) +
          call +
          call,
      ),
    );
    const archive = file(".codex/archived_sessions/rollout.jsonl.zst");
    copyFileSync(codex, archive);
    const params = {
      since: at - 1,
      until: at + 2,
      buckets: [at - 1, at + 1],
      by: "model",
      offset: 0,
    } as const;
    const query = { ...params, buckets: [...params.buckets], scope: "all" as const };
    expect((await usageReport(history, { ...query, scope: "whaleshark" })).totals.input).toBe(3);
    expect(native.rows).toHaveLength(0);
    await native.refresh();
    const result = usageReportResultSchema.parse(await usageReport(history, query));
    expect(result.totals).toMatchObject({
      input: 14,
      output: 6,
      cacheRead: 6,
      cacheWrite: 4,
      turns: 3,
    });
    const original = { ...query, agent: "claudecode" };
    const before = await usageReport(history, original);
    const store = new SessionStore(db);
    db.exec("SAVEPOINT rewind");
    new PointStore(db).setHead({ ...store.session("s")!, reference: undefined });
    expect((await usageReport(history, query)).totals).toEqual(result.totals);
    db.exec("ROLLBACK TO rewind; RELEASE rewind");
    store.switchAgent("s", {
      agent: "codex",
      earlierAgents: [{ id: "claudecode", name: "Claude Code" }],
      mode: "ask",
      seq: 2,
      pendingHandover: 2,
      model: null,
      thinkingLevel: null,
    });
    expect((await usageReport(history, query)).totals).toEqual(result.totals);
    expect((await usageReport(history, original)).totals).toEqual(before.totals);
    expect(result.trend?.find((t) => t.agent === "codex")?.values).toEqual([
      [12, 0],
      [0, 0],
    ]);
    expect(
      (await usageReport(history, { ...query, by: "project", project: "p" })).rows,
    ).toMatchObject([{ name: "Example", input: 10 }]);
    expect(
      (await usageReport(history, { ...query, by: "session", agent: "codex" })).rows,
    ).toMatchObject([{ title: expect.stringContaining("other"), input: 4 }]);
    appendFileSync(path, claude("outside", "c"));
    rmSync(codex);
    await native.refresh();
    expect((await usageReport(history, query)).totals.cacheRead).toBe(6);
    rmSync(archive);
    await native.refresh();
    expect((await usageReport(history, query)).totals).toMatchObject({ input: 17, cacheRead: 0 });
    db.exec(`INSERT INTO sessions(id,project_id,agent,title,state,created,last_activity,seq,agent_reference) VALUES ('t','p','claudecode','Test','done',1,1,1,'outside');
 INSERT INTO usage(session_id,project_id,agent,turn_seq,at,model,input,output,cache_read,cache_write) VALUES ('t','p','claudecode',1,${at},'m',7,2,0,0)`);
    db.prepare("UPDATE sessions SET created=? WHERE id='t'").run(at + 1);
    expect((await usageReport(history, query)).totals.input).toBe(10);
    db.exec("SAVEPOINT retained");
    history.takeOver("claudecode", "outside", at + 1);
    store.setReference("t", undefined);
    expect((await usageReport(history, query)).totals.input).toBe(24);
    db.exec("ROLLBACK TO retained");
    history.takeOver("claudecode", "outside", at + 1);
    deleteSessionRecords(db, "t");
    expect((await usageReport(history, query)).totals.input).toBe(24);
    db.exec("ROLLBACK TO retained; RELEASE retained");
    db.prepare("UPDATE sessions SET created=? WHERE id='t'").run(at);
    const managed = await usageReport(history, query);
    expect(managed.totals.input).toBe(10);
    store.setReference("t", undefined);
    expect((await usageReport(history, query)).totals).toEqual(managed.totals);
  } finally {
    db.close();
    clear();
  }
});

test("reads local database and session summaries without counting cache hits twice", async () => {
  const { native, file, clear } = fixture();
  try {
    const db = new DatabaseSync(file(".local/share/opencode/opencode.db"));
    db.exec(
      "CREATE TABLE session_v2(id,directory); CREATE TABLE session_message(id,session_id,type,time_created,data); INSERT INTO session_v2 VALUES('s','/p')",
    );
    db.prepare("INSERT INTO session_message VALUES('msg','s','assistant',?,?)").run(
      at,
      JSON.stringify({
        model: { id: "x", providerID: "p" },
        tokens: { input: 5, output: 4, reasoning: 1, cache: { read: 3 } },
        cost: 0.25,
      }),
    );
    db.close();
    writeFileSync(
      file(".pi/agent/sessions/p.jsonl"),
      line({
        type: "message",
        id: "i",
        message: { role: "assistant", model: "foo", usage: { input: 4, output: 3, cacheWrite: 2 } },
      }),
    );
    const summary = line({
      type: "session.shutdown",
      data: {
        modelMetrics: { m: { usage: { inputTokens: 11, cacheReadTokens: 5, outputTokens: 3 } } },
      },
    });
    writeFileSync(file(".copilot/session-state/s/events.jsonl"), summary + summary);
    writeFileSync(
      file(".grok/sessions/g.jsonl"),
      line({
        session_id: "g",
        modelId: "grok",
        usage: { inputTokens: 10, cachedReadTokens: 2, outputTokens: 4 },
      }),
    );
    const ag = new DatabaseSync(file(".gemini/antigravity-cli/conversations/a.db"));
    ag.exec("CREATE TABLE steps(idx,metadata); CREATE TABLE gen_metadata(data)");
    const seconds = Math.floor(at / 1000);
    const stamp = [0, 7, 14, 21, 28].map(
      (shift, i) => ((seconds >>> shift) & 127) + (i === 4 ? 0 : 128),
    );
    ag.prepare("INSERT INTO steps VALUES(1,?)").run(
      Buffer.from([10, 6, 8, ...stamp, 74, 9, 16, 7, 24, 3, 40, 4, 58, 1, 65]),
    );
    ag.prepare("INSERT INTO gen_metadata VALUES(?)").run(
      Buffer.from([10, 9, 34, 3, 58, 1, 65, 154, 1, 1, 109]),
    );
    ag.close();
    await native.refresh();
    expect(native.rows).toHaveLength(5);
    expect(native.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          agent: "opencode",
          model: "p/x",
          output: 5,
          read: 3,
          cost: 250000,
        }),
        expect.objectContaining({ agent: "pi", write: 2 }),
        expect.objectContaining({ agent: "copilot", input: 6, read: 5 }),
        expect.objectContaining({ agent: "grok", input: 8, read: 2 }),
        expect.objectContaining({ agent: "antigravity", model: "m", input: 7, output: 3, read: 4 }),
      ]),
    );
  } finally {
    clear();
  }
});

test("a snapshot finds new Claude sessions after the clock is corrected backwards", async () => {
  const { native, file, clear } = fixture();
  const now = vi.spyOn(Date, "now").mockReturnValue(at + 86400000);
  try {
    await native.refresh();
    now.mockReturnValue(at + 10000);
    writeFileSync(
      file(".claude/projects/x/log.jsonl"),
      line({
        type: "assistant",
        sessionId: "outside",
        cwd: "/example",
        message: { id: "new", model: "m", usage: { input_tokens: 7, output_tokens: 2 } },
      }),
    );
    expect((await native.snapshot()).rows).toHaveLength(1);
  } finally {
    now.mockRestore();
    clear();
  }
});

test.each([false, true])(
  "Copilot keeps the last shutdown per model before takeover, reimported: %s",
  async (again) => {
    const { native, file, clear } = fixture();
    const db = memoryDatabase();
    try {
      const history = new UsageHistory(db, new TestClock(), () => {
        throw new Error("unexpected failure");
      });
      history.native = native;
      const summary = (n: number) =>
        line({
          timestamp: new Date(at + n).toISOString(),
          type: "session.shutdown",
          data: {
            modelMetrics: {
              m: { usage: { inputTokens: n } },
              other: { usage: { inputTokens: n * 10 } },
            },
          },
        });
      writeFileSync(
        file(".copilot/session-state/s/events.jsonl"),
        summary(1) + summary(2) + summary(4),
      );
      await native.refresh();
      const query = { since: at, until: at + 10, by: "model", offset: 0, scope: "all" } as const;
      expect((await usageReport(history, query)).totals.input).toBe(44);
      db.exec("INSERT INTO projects(id,name,path) VALUES ('p','Example','/example')");
      const take = (created: number) => {
        history.takeOver("copilot", "s", created);
        db.prepare(
          "INSERT INTO sessions(id,project_id,agent,title,state,created,last_activity,seq,agent_reference) VALUES ('s','p','copilot','Test','done',?,?,1,'s')",
        ).run(created, created);
      };
      if (again) {
        take(at + 2);
        deleteSessionRecords(db, "s");
      }
      take(at + 3);
      expect((await usageReport(history, query)).totals.input).toBe(22);
      db.exec(
        `INSERT INTO usage(session_id,project_id,agent,turn_seq,at,model,input,output,cache_read,cache_write) VALUES ('s','p','copilot',1,${at + 5},'m',3,2,0,0)`,
      );
      expect((await usageReport(history, query)).totals.input).toBe(25);
      deleteSessionRecords(db, "s");
      expect((await usageReport(history, query)).totals.input).toBe(25);
    } finally {
      db.close();
      clear();
    }
  },
);
