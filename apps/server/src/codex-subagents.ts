import { randomUUID } from "node:crypto";
import { subagentLimits as limits, type Subagent } from "@whaleshark/protocol";
import { maxEarlyNotifications, maxOpenItems, type MappingSink } from "./codex-mapping.ts";
import { validId } from "./codex-prompts.ts";
import { validThread } from "./codex-requests.ts";
import { isFields, type Fields } from "./codex-rpc.ts";
import { codexCounts } from "./codex-usage.ts";
import { cutString } from "./item-size.ts";
import { maxSubagents, omittedSubagents, SubagentProgress } from "./subagent-progress.ts";
import { systemSessionClock, type SessionClock } from "./timeline.ts";

type End = Exclude<Subagent["status"], "running">;
type Report = Pick<Subagent, "result" | "resultCut">;
type Show = () => void;

interface Spawn {
  key: string;
  sender: string;
  turn: string;
  receivers: string[];
  description: string;
  show?: Show;
  matched: boolean;
}

interface Run {
  turn: string;
  start: number;
  tools: Set<string>;
  lastTool?: string;
  tokens?: number;
  baseline: number;
  end?: { status: End; duration: number };
}

interface Candidate {
  parent?: string;
  name?: string;
  run?: Run;
  spawn?: Spawn;
  report?: Report;
  ambiguous?: boolean;
}

interface Child {
  key: string;
  parent: string;
  run: Run;
  content: Subagent;
  updates: SubagentProgress;
  report?: Report;
  reused: boolean;
}

function receivers(item: Fields, sender: string, main: string) {
  if (item.senderThreadId !== sender || !Array.isArray(item.receiverThreadIds)) return;
  const ids = new Set<string>();
  for (const id of item.receiverThreadIds) {
    if (!validThread(id) || id === main || id === sender) return;
    if (ids.size >= maxEarlyNotifications && !ids.has(id)) return;
    ids.add(id);
  }
  return [...ids];
}

function toolName(item: Fields) {
  switch (item.type) {
    case "commandExecution":
    case "fileChange":
      if (item.status === "completed" || item.status === "failed" || item.status === "declined")
        return item.type;
      break;
    case "dynamicToolCall":
    case "mcpToolCall":
    case "collabAgentToolCall":
      if (
        (item.status === "completed" ||
          item.status === "failed" ||
          (item.type === "collabAgentToolCall" && item.status === "interrupted")) &&
        typeof item.tool === "string"
      )
        return item.tool;
      break;
    case "webSearch":
    case "imageView":
    case "imageGeneration":
      return item.type;
  }
}

function figures(run: Run): Subagent["progress"] {
  if (!run.tools.size && run.tokens === undefined) return null;
  return {
    toolUses: run.tools.size,
    tokens: run.tokens ?? 0,
    lastTool: run.lastTool ?? null,
    summary: null,
  };
}

export class CodexSubagents {
  #clock: SessionClock;
  #sink: MappingSink;
  #main = "";
  #turn?: string;
  #children = new Map<string, Child>();
  #candidates = new Map<string, Candidate>();
  #spawns = new Map<string, Spawn>();
  #calls = new Set<string>();
  #targets = new Map<string, Map<string, string>>();
  #seen = new Set<string>();
  #omitted = new Set<string>();
  #created = 0;
  #lookup?: string;

  constructor(sink: MappingSink) {
    this.#sink = sink;
    this.#clock = sink.clock ?? systemSessionClock;
  }

  repeated({ threadId, turn }: Fields) {
    return (
      validThread(threadId) &&
      threadId !== this.#main &&
      isFields(turn) &&
      validId(turn.id) &&
      this.#seen.has(JSON.stringify([threadId, turn.id]))
    );
  }

  exclude(thread: string) {
    this.#lookup = thread;
  }

  start(main: string, turn: string) {
    this.#main = main;
    this.#turn = turn;
  }

  finish() {
    for (const spawn of this.#spawns.values()) if (!spawn.matched) spawn.show?.();
    if (this.#omitted.size) this.#sink.report(omittedSubagents(this.#omitted.size));
    this.#reset();
  }

  #reset() {
    this.#turn = undefined;
    this.#created = 0;
    this.#omitted.clear();
    this.#calls.clear();
    this.#targets.clear();
    this.#spawns.clear();
    this.#candidates.clear();
  }

  close() {
    this.#reset();
    for (const child of this.#children.values()) child.updates.cancel();
    this.#children.clear();
    this.#seen.clear();
  }

  #text(value: string, thread: string, limit: number) {
    const safe = (this.#sink.scrubChild?.(value) ?? value)
      .replaceAll(thread, "…")
      .replaceAll(this.#main, "…")
      .replace(/[\p{Cc}\p{Cs}]/gu, " ");
    return structuredClone(cutString(safe, limit));
  }

  #result(item: Fields, thread: string): Report | undefined {
    if (!isFields(item.agentsStates)) return;
    const state = item.agentsStates[thread];
    if (!isFields(state) || state.status !== "completed" || typeof state.message !== "string")
      return;
    const text = this.#text(state.message, thread, limits.result + 1);
    const result = cutString(text, limits.result);
    return { result, resultCut: result !== text };
  }

  #candidate(thread: string) {
    let candidate = this.#candidates.get(thread);
    if (!candidate && this.#turn && this.#candidates.size < maxSubagents) {
      candidate = {};
      this.#candidates.set(structuredClone(thread), candidate);
    }
    return candidate;
  }

  #threadStarted(thread: Fields) {
    const { id, parentThreadId: parent, source } = thread;
    if (!validThread(id) || id === this.#main || id === this.#lookup) return;
    const child = this.#children.get(id);
    const details = isFields(source) ? source.subagent : undefined;
    const spawn =
      isFields(details) && isFields(details.thread_spawn) ? details.thread_spawn : undefined;
    if (
      !validThread(parent) ||
      parent === id ||
      (details !== undefined && spawn?.parent_thread_id !== parent)
    ) {
      if (!child) {
        const candidate = this.#candidate(id);
        if (candidate) candidate.ambiguous = true;
      }
      return;
    }
    const name = [
      thread.agentRole,
      spawn?.agent_role,
      thread.agentNickname,
      spawn?.agent_nickname,
      thread.name,
    ].find((s): s is string => typeof s === "string" && !!s.trim());
    if (child) {
      if (name && !child.content.name && child.parent === parent && !child.reused) {
        child.content = { ...child.content, name: this.#text(name, id, limits.name) };
        this.#change(child);
      }
      return;
    }
    const candidate = this.#candidate(id);
    if (!candidate) return;
    if (candidate.parent && candidate.parent !== parent) candidate.ambiguous = true;
    candidate.parent = structuredClone(parent);
    if (name) candidate.name = this.#text(name, id, limits.name);
  }

  observe(method: string, params: Fields) {
    const { threadId, thread, turn, turnId, item } = params;
    if (method === "thread/started" && isFields(thread)) return this.#threadStarted(thread);
    if (!validThread(threadId) || threadId === this.#main || threadId === this.#lookup) return;
    const child = this.#children.get(threadId);
    if (
      method === "turn/started" &&
      isFields(turn) &&
      validId(turn.id) &&
      turn.status === "inProgress"
    ) {
      const key = JSON.stringify([threadId, turn.id]);
      if (!child && !this.#turn) return;
      this.#seen.add(key);
      if (this.#seen.size > maxEarlyNotifications)
        this.#seen.delete(this.#seen.values().next().value!);
      const run: Run = {
        turn: structuredClone(turn.id),
        start: this.#clock.now(),
        tools: new Set(),
        baseline: child ? child.run.baseline + (child.run.tokens ?? 0) : 0,
      };
      if (child) {
        this.#end(child.run, "stopped", child);
        return this.#publish(threadId, run, child.parent, child.content, child);
      }
      const candidate = this.#candidate(threadId);
      if (!candidate) return;
      if (candidate.run) candidate.ambiguous = true;
      candidate.run = run;
      return this.#pair(threadId, candidate);
    }
    const run = child?.run ?? this.#candidates.get(threadId)?.run;
    if (!run || run.end) return;
    if (method === "thread/closed") return this.#end(run, "stopped", child);
    if (method === "turn/completed" && isFields(turn) && turn.id === run.turn) {
      if (turn.status === "completed") this.#end(run, "done", child);
      if (turn.status === "failed") this.#end(run, "failed", child);
      if (turn.status === "interrupted") this.#end(run, "stopped", child);
      return;
    }
    if (turnId !== run.turn) return;
    if (method === "thread/tokenUsage/updated" && isFields(params.tokenUsage)) {
      const total = params.tokenUsage.total;
      if (!isFields(total) || !codexCounts(total) || typeof total.totalTokens !== "number") return;
      const tokens = total.totalTokens - run.baseline;
      if (tokens < 0 || tokens <= (run.tokens ?? -1)) return;
      run.tokens = tokens;
    } else if (
      (method === "item/completed" || method === "item/started") &&
      isFields(item) &&
      validId(item.id)
    ) {
      if (item.type === "collabAgentToolCall")
        this.call(threadId, turnId, item, method === "item/completed");
      if (method !== "item/completed" || run.tools.size >= maxOpenItems || run.tools.has(item.id))
        return;
      const tool = toolName(item);
      if (!tool) return;
      run.tools.add(structuredClone(item.id));
      run.lastTool = this.#text(tool, threadId, limits.lastTool);
    } else return;
    if (child) child.updates.update(() => this.#change(child));
  }

  call(sender: string, turn: string, item: Fields, complete: boolean, show?: Show): boolean {
    if (!validId(item.id)) return false;
    const key = JSON.stringify([sender, turn, item.id]);
    if (this.#calls.has(key)) return true;
    const ids = receivers(item, sender, this.#main);
    if (this.#calls.size >= maxEarlyNotifications) return false;
    const held = this.#spawns.get(key);
    if (held && item.tool !== "spawnAgent") {
      this.#spawns.delete(key);
      held.show?.();
      this.#calls.add(key);
      return true;
    }
    if (item.tool !== "spawnAgent") {
      if (ids && (item.tool === "wait" || item.tool === "closeAgent" || item.tool === "sendInput"))
        this.#reports(key, sender, item, ids, complete);
      return false;
    }
    if (!this.#turn) return false;
    let spawn = held;
    if (!spawn) {
      if (
        !ids ||
        this.#spawns.size >= maxSubagents ||
        (!complete && (ids.length > maxSubagents || item.status !== "inProgress"))
      )
        return false;
      spawn = {
        key,
        sender,
        turn,
        receivers: [],
        description: "",
        matched: false,
      };
      this.#spawns.set(key, spawn);
    }
    if (!complete) {
      if (held) return true;
      spawn.show = show;
      spawn.receivers = ids ?? [];
      if (typeof item.prompt === "string")
        spawn.description = this.#text(item.prompt, sender, limits.description);
      return true;
    }
    this.#calls.add(key);
    const start = spawn.show;
    spawn.show = () => {
      start?.();
      show?.();
    };
    if (
      !ids?.length ||
      item.status !== "completed" ||
      spawn.receivers.some((id) => !ids.includes(id))
    ) {
      this.#spawns.delete(key);
      spawn.show();
      return true;
    }
    if (typeof item.prompt === "string")
      spawn.description = this.#text(item.prompt, sender, limits.description);
    spawn.receivers = [];
    for (const id of ids) {
      if (id === this.#lookup || this.#children.has(id) || this.#omitted.has(id)) continue;
      const candidate = this.#candidate(id);
      if (!candidate) {
        if (this.#omitted.size < maxEarlyNotifications) this.#omitted.add(id);
        spawn.matched = true;
        continue;
      }
      if (candidate.spawn && candidate.spawn !== spawn) candidate.ambiguous = true;
      candidate.spawn = spawn;
      candidate.report = this.#result(item, id);
      this.#pair(id, candidate);
    }
    if (spawn.matched) this.#spawns.delete(key);
    return true;
  }

  #reports(key: string, sender: string, item: Fields, ids: string[], complete: boolean) {
    if (!complete) {
      if (!this.#targets.has(key) && this.#targets.size < maxOpenItems) {
        const runs = new Map<string, string>();
        for (const id of ids) {
          const child = this.#children.get(id);
          if (child?.parent === sender) runs.set(id, child.run.turn);
        }
        this.#targets.set(key, runs);
      }
      return;
    }
    const runs = this.#targets.get(key);
    this.#targets.delete(key);
    this.#calls.add(key);
    if (item.status !== "completed") return;
    for (const id of ids) {
      const child = this.#children.get(id);
      if (
        !child ||
        child.parent !== sender ||
        child.report ||
        (runs ? runs.get(id) !== child.run.turn : child.reused)
      )
        continue;
      child.report = this.#result(item, id);
      if (child.report && child.run.end) this.#change(child);
    }
  }

  #pair(id: string, candidate: Candidate) {
    const { spawn, run, parent, name, report } = candidate;
    if (!spawn || !run || candidate.ambiguous || (parent && parent !== spawn.sender)) return;
    const starter = this.#children.get(spawn.sender);
    if (spawn.sender !== this.#main && starter?.run.turn !== spawn.turn) return;
    spawn.matched = true;
    this.#spawns.delete(spawn.key);
    spawn.show = undefined;
    this.#candidates.delete(id);
    if (!run.end) this.#sink.requests?.paired(id, run.turn);
    this.#publish(
      id,
      run,
      spawn.sender,
      {
        name: name ?? null,
        description: spawn.description.replaceAll(id, "…"),
        depth: Math.min(limits.depth, (starter?.content.depth ?? 0) + 1),
      },
      undefined,
      report,
    );
    for (const [nested, pending] of this.#candidates) {
      if (pending.spawn?.sender === id) this.#pair(nested, pending);
    }
  }

  #publish(
    id: string,
    run: Run,
    parent: string,
    details: Pick<Subagent, "name" | "description" | "depth">,
    old?: Child,
    report?: Report,
  ) {
    if (this.#turn && (this.#created >= maxSubagents || (!old && !this.#makeRoom()))) {
      if (this.#omitted.size < maxEarlyNotifications) this.#omitted.add(id);
      return;
    }
    const child: Child = {
      key: !this.#turn && old ? old.key : randomUUID(),
      run,
      parent,
      report,
      reused: !!old,
      updates: new SubagentProgress(this.#clock),
      content: {
        kind: "subagent",
        name: details.name,
        description: details.description,
        depth: details.depth,
        status: "running",
        duration: null,
        result: null,
        resultCut: false,
        progress: null,
      },
    };
    if (this.#turn) this.#children.delete(id);
    this.#children.set(structuredClone(id), child);
    if (this.#turn) {
      this.#created++;
      this.#sink.report({
        type: "item-added",
        key: child.key,
        content: child.content,
        ...(old && { replacesSubagent: old.key }),
      });
    } else this.#change(child);
    if (run.end || figures(run)) child.updates.update(() => this.#change(child));
  }

  #makeRoom() {
    if (this.#children.size < maxSubagents) return true;
    for (const [id, child] of this.#children) {
      if (child.run.end) return this.#children.delete(id);
    }
    return false;
  }

  #end(run: Run, status: End, child?: Child) {
    if (run.end) return;
    const duration = this.#clock.now() - run.start;
    run.end = { status, duration: Number.isSafeInteger(duration) && duration > 0 ? duration : 0 };

    if (child) {
      child.updates.cancel();
      this.#change(child);
    }
  }

  #change(child: Child) {
    const { run, content } = child;
    child.content = {
      ...content,
      progress: figures(run),
      ...run.end,
      ...(run.end && child.report),
      ...(run.end?.status === "failed" && { error: "The subagent failed" }),
    };
    this.#sink.report({ type: "item-changed", key: child.key, content: child.content });
  }
}
