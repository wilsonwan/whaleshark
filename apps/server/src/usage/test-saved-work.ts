import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

/** Where each agent saves the conversation that `saveWork` writes. */
export const savedPlaces = {
  claudecode: ".claude/projects/x/log.jsonl",
  codex: ".codex/sessions/d/rollout.jsonl",
  opencode: ".local/share/opencode/opencode.db",
  pi: ".pi/agent/sessions/p.jsonl",
  copilot: ".copilot/session-state/s/events.jsonl",
  grok: ".grok/sessions/g.jsonl",
  antigravity: ".gemini/antigravity-cli/conversations/a.db",
} as const;
export type SavingAgent = keyof typeof savedPlaces;
export const savingAgents = Object.keys(savedPlaces) as SavingAgent[];

const logs = {
  claudecode: [
    {
      type: "assistant",
      sessionId: "outside",
      cwd: "/example",
      message: { id: "a", model: "m", usage: { input_tokens: 7, output_tokens: 2 } },
    },
  ],
  codex: [
    { type: "session_meta", payload: { id: "thread", cwd: "/other" } },
    { type: "turn_context", payload: { model: "model" } },
    {
      type: "event_msg",
      payload: {
        type: "token_count",
        info: {
          total_token_usage: { total_tokens: 12 },
          last_token_usage: { input_tokens: 10, cached_input_tokens: 6, output_tokens: 2 },
        },
      },
    },
  ],
  pi: [
    {
      type: "message",
      id: "i",
      message: { role: "assistant", model: "foo", usage: { input: 4, output: 3, cacheWrite: 2 } },
    },
  ],
  copilot: Array(2).fill({
    type: "session.shutdown",
    data: {
      modelMetrics: { m: { usage: { inputTokens: 11, cacheReadTokens: 5, outputTokens: 3 } } },
    },
  }),
  grok: [
    {
      session_id: "g",
      modelId: "grok",
      usage: { inputTokens: 10, cachedReadTokens: 2, outputTokens: 4 },
    },
  ],
};

function saveOpenCode(path: string, at: number) {
  const db = new DatabaseSync(path);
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
}

function saveAntigravity(path: string, at: number) {
  const db = new DatabaseSync(path);
  db.exec("CREATE TABLE steps(idx,metadata); CREATE TABLE gen_metadata(data)");
  const seconds = Math.floor(at / 1000);
  const stamp = [0, 7, 14, 21, 28].map(
    (shift, i) => ((seconds >>> shift) & 127) + (i === 4 ? 0 : 128),
  );
  db.prepare("INSERT INTO steps VALUES(1,?)").run(
    Buffer.from([10, 6, 8, ...stamp, 74, 9, 16, 7, 24, 3, 40, 4, 58, 1, 65]),
  );
  db.prepare("INSERT INTO gen_metadata VALUES(?)").run(
    Buffer.from([10, 9, 34, 3, 58, 1, 65, 154, 1, 1, 109]),
  );
  db.close();
}

/** Writes one conversation as each of the agents saves it by itself. */
export function saveWork(home: string, at: number, agents: readonly SavingAgent[] = savingAgents) {
  const timestamp = new Date(at).toISOString();
  for (const agent of agents) {
    const path = join(home, savedPlaces[agent]);
    mkdirSync(dirname(path), { recursive: true });
    if (agent === "opencode") saveOpenCode(path, at);
    else if (agent === "antigravity") saveAntigravity(path, at);
    else
      writeFileSync(
        path,
        logs[agent].map((row) => JSON.stringify({ timestamp, ...row }) + "\n").join(""),
      );
  }
}
