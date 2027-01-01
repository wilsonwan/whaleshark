import { modelIdSchema } from "@whaleshark/protocol";
import { ExpiredRequests } from "./native-expired.ts";

export interface NativeUsage {
  agent: string;
  session: string;
  cwd: string;
  at: number;
  model: string | null;
  input: number;
  output: number;
  read: number;
  write: number;
  cost: number | null;
  fast?: boolean;
}

export interface LogState {
  session: string;
  cwd: string;
  model: string;
  total: number;
  fast?: boolean;
}

export type UsageRows = Map<string, NativeUsage | null>;

export function fields(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
function text(value: unknown) {
  return typeof value === "string" && value.length <= 4096 ? value : "";
}
export function count(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}
export function dollars(value: unknown) {
  return typeof value === "number" && value >= 0 && value <= 1e6 ? Math.round(value * 1e6) : null;
}
export function speedOf(row: Record<string, unknown>) {
  const speed = row.speed ?? row.service_tier ?? row.serviceTier;
  if (speed === "fast" || speed === "priority") return true;
  if (speed === "standard" || speed === "normal" || speed === "default") return false;
  return typeof row.fast === "boolean" ? row.fast : undefined;
}
export class UsageLog {
  agent: string;
  session: string;
  cwd: string;
  model: string;
  total: number;
  fast?: boolean;
  rows: UsageRows = new Map();
  expired: ExpiredRequests;
  #since: number;
  #known?: (key: string) => boolean;
  constructor(
    agent: string,
    session: string,
    since: number,
    state?: LogState,
    known?: (key: string) => boolean,
    expired = new ExpiredRequests(),
  ) {
    this.agent = agent;
    this.session = state?.session ?? session;
    this.cwd = state?.cwd ?? "";
    this.model = state?.model ?? "";
    this.fast = state?.fast;
    this.total = state?.total ?? 0;
    this.#since = since;
    this.#known = known;
    this.expired = expired;
  }
  get state(): LogState {
    const { session, cwd, model, total } = this;
    return { session, cwd, model, total, fast: this.fast };
  }
  add(
    id: unknown,
    at: number,
    model: unknown,
    input: number,
    output: number,
    read = 0,
    write = 0,
    cost: number | null = null,
    fast?: boolean,
  ) {
    const key = text(id);
    if (
      !key ||
      !this.session ||
      !count(at) ||
      ![input, output, read, write].every((n) => count(n) === n) ||
      !(input || output || read || write || cost)
    )
      return;
    if (at < this.#since) {
      if (this.agent === "copilot") return;
      if (this.#known?.(key)) this.rows.set(key, null);
      else {
        this.expired.add(key);
        this.rows.delete(key);
      }
      return;
    }
    this.rows.set(key, {
      agent: this.agent,
      session: this.session,
      cwd: this.cwd,
      at,
      model: modelIdSchema.safeParse(model).data ?? null,
      input,
      output,
      read,
      write,
      cost,
      ...(fast !== undefined && { fast }),
    });
  }
  parse(line: string) {
    let row;
    try {
      row = fields(JSON.parse(line));
    } catch {
      return;
    }
    const at = Date.parse(text(row.timestamp));
    const message = fields(row.message);
    const usage = fields(message.usage);
    const payload = fields(row.payload);
    switch (this.agent) {
      case "codex": {
        if (row.type === "session_meta") {
          this.session = text(payload.id) || this.session;
          this.cwd = text(payload.cwd);
          this.model = text(payload.model);
          this.total = 0;
          this.fast = undefined;
        }
        if (row.type === "turn_context") {
          this.model = text(payload.model) || this.model;
          this.fast = speedOf(payload);
        }
        if (row.type !== "event_msg" || payload.type !== "token_count") return;
        const info = fields(payload.info),
          last = fields(info.last_token_usage);
        const total = count(fields(info.total_token_usage).total_tokens);
        if (total && total === this.total) return;
        this.total = total;
        const read = count(last.cached_input_tokens);
        this.add(
          this.session + ":" + (total || at),
          at,
          this.model,
          count(last.input_tokens) - read,
          count(last.output_tokens),
          read,
          count(last.cache_write_input_tokens),
          null,
          speedOf(last) ?? speedOf(info) ?? speedOf(payload) ?? this.fast,
        );
        return;
      }
      case "claudecode":
        if (row.type !== "assistant") return;
        this.session = text(row.sessionId) || this.session;
        this.cwd = text(row.cwd);
        this.add(
          message.id,
          at,
          message.model,
          count(usage.input_tokens),
          count(usage.output_tokens),
          count(usage.cache_read_input_tokens),
          count(usage.cache_creation_input_tokens),
          null,
          speedOf(usage) ?? speedOf(message),
        );
        return;
      case "pi":
        if (row.type === "session") {
          this.session = text(row.id) || this.session;
          this.cwd = text(row.cwd);
        }
        if (row.type === "message" && message.role === "assistant")
          this.add(
            text(message.responseId) || this.session + ":" + text(row.id),
            at,
            message.model,
            count(usage.input),
            count(usage.output),
            count(usage.cacheRead),
            count(usage.cacheWrite),
            dollars(fields(usage.cost).total),
            speedOf(usage) ?? speedOf(message),
          );
        return;
      case "copilot": {
        const data = fields(row.data);
        if (row.type === "session.start") {
          this.session = text(data.sessionId) || this.session;
          this.cwd = text(fields(data.context).cwd);
        }
        if (row.type !== "session.shutdown") return;
        for (const [model, metric] of Object.entries(fields(data.modelMetrics))) {
          const u = fields(fields(metric).usage),
            read = count(u.cacheReadTokens);
          this.add(
            this.session + ":" + model + ":" + at,
            at,
            model,
            count(u.inputTokens) - read,
            count(u.outputTokens),
            read,
            count(u.cacheWriteTokens),
            null,
            speedOf(u) ?? speedOf(fields(metric)),
          );
        }
        return;
      }
      case "grok": {
        const u = fields(row.usage);
        this.session = text(row.session_id) || this.session;
        this.add(
          text(row.id) || this.session + ":" + at,
          at,
          row.modelId,
          count(u.inputTokens) - count(u.cachedReadTokens),
          count(u.outputTokens),
          count(u.cachedReadTokens),
          count(u.cacheCreationTokens),
          null,
          speedOf(u) ?? speedOf(row),
        );
      }
    }
  }
}
