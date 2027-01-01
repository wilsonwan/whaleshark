import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  errorCode,
  maxBranchHintCharacters,
  type ComparisonRequest,
  type ComparisonResult,
  type ParsedParams,
} from "@whaleshark/protocol";
import { MethodError } from "./method-error.ts";
import { inDurableTransaction } from "./session-store.ts";

type Outcome = ComparisonResult["results"][number];
type Start = ParsedParams<"sessions.start"> & {
  comparison: { id: string; position: number; commit: string };
};
interface Operations {
  resolve: (project: string, base: ComparisonRequest["base"]) => Promise<string>;
  start: (params: Start) => Promise<{ session: { id: string } }>;
  send: (params: ParsedParams<"sessions.send">) => unknown;
}
const failure = (cause: unknown) =>
  cause instanceof MethodError
    ? { code: cause.code, message: cause.message }
    : { code: errorCode.failed, message: "Could not complete this comparison." };

export function comparisons(db: DatabaseSync, operations: Operations) {
  const running = new Map<string, { hash: string; answer: Promise<ComparisonResult> }>();
  const read = db.prepare(
    "SELECT fingerprint,session,outcome FROM model_comparisons WHERE batch=? ORDER BY position",
  );
  const reserve = db.prepare(
    "INSERT INTO model_comparisons(batch,position,fingerprint,agent,model) VALUES(?,?,?,?,?)",
  );
  const finish = db.prepare("UPDATE model_comparisons SET outcome=? WHERE batch=? AND position=?");
  const arrived = db.prepare("SELECT 1 FROM timeline_items WHERE session_id=? AND id=?");
  const conflict = () =>
    new MethodError(
      errorCode.invalidParams,
      "That comparison key already belongs to another task.",
    );
  async function run(request: ComparisonRequest, hash: string): Promise<ComparisonResult> {
    const { key, project, choices, text, base } = request;
    const rows = read.all(key);
    if (rows.length) {
      if (rows[0]!.fingerprint !== hash) throw conflict();
      const error = {
        code: errorCode.failed,
        message: "The server stopped before this start finished.",
      };
      return {
        results: rows.map(({ session, outcome }): Outcome => {
          if (typeof outcome === "string") return JSON.parse(outcome) as Outcome;
          if (typeof session !== "string") return { state: "not-started", error };
          return arrived.get(session, key)
            ? { state: "started", session }
            : { state: "not-sent", session, error };
        }),
      };
    }
    inDurableTransaction(db, () =>
      choices.forEach(({ agent, model }, i) => reserve.run(key, i, hash, agent, model)),
    );
    function save(position: number, result: Outcome) {
      inDurableTransaction(db, () => finish.run(JSON.stringify(result), key, position));
      return result;
    }
    let commit: string;
    try {
      commit = await operations.resolve(project, base);
    } catch (cause) {
      return {
        results: choices.map((_, i) => save(i, { state: "not-started", error: failure(cause) })),
      };
    }
    const hint = Array.from(text.trim()).slice(0, maxBranchHintCharacters).join("");
    const results = await Promise.all(
      choices.map(async (choice, position) => {
        let session: string | undefined;
        try {
          const started = await operations.start({
            ...choice,
            project,
            worktree: { base, hint },
            comparison: { id: key, position, commit },
          });
          session = started.session.id;
          await operations.send({ session, key, text });
        } catch (cause) {
          const error = failure(cause);
          return save(
            position,
            session ? { state: "not-sent", session, error } : { state: "not-started", error },
          );
        }
        return save(position, { state: "started", session });
      }),
    );
    return { results };
  }
  return async (request: ComparisonRequest) => {
    const hash = createHash("sha256").update(JSON.stringify(request)).digest("hex");
    const prior = running.get(request.key);
    if (prior) {
      if (prior.hash !== hash) throw conflict();
      return prior.answer;
    }
    const answer = run(request, hash);
    running.set(request.key, { hash, answer });
    try {
      return await answer;
    } finally {
      running.delete(request.key);
    }
  };
}
