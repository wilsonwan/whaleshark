import { randomUUID } from "node:crypto";
import {
  maxBackgroundTextLength,
  subagentLimits as limits,
  type Subagent,
} from "@whaleshark/protocol";
import type { BackgroundWork } from "./adapter.ts";
import { codexMarks } from "./codex-marks.ts";
import { maxEarlyNotifications, maxOpenItems } from "./codex-mapping-limits.ts";
import type { MappingSink } from "./codex-mapping.ts";
import { validId } from "./codex-prompts.ts";
import { validThread } from "./codex-requests.ts";
import { isFields, type Fields } from "./codex-rpc.ts";
import { codexCounts } from "./codex-usage.ts";
import { maxSubagents, omittedSubagents, SubagentProgress } from "./subagent-progress.ts";
import { readableReport, stepLabel, SubagentSteps } from "./subagent-steps.ts";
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
  task?: string;
  show?: Show;
  matched: boolean;
}

interface Run {
  turn: string;
  start: number;
  tools: Set<string>;
  steps?: SubagentSteps;
  lastTool?: string;
  tokens?: number;
  baseline?: number;
  total?: number;
  end?: { status: End; duration: number };
  announcedEnd?: boolean;
  final?: Report;
}

interface Candidate {
  parent?: string;
  name?: string;
  run?: Run;
  completion?: Run;
  report?: { sender: string; value: Report };
  ambiguous?: boolean;
  completionId?: string;
}

interface Child {
  key: string;
  parent: string;
  run: Run;
  content: Subagent;
  updates: SubagentProgress;
  report?: Report;
  parentTurn?: string;
  activity?: boolean;
  reused?: "same-turn" | "other-turn";
  previousResult?: string | null;
}

function receivers(item: Fields, sender: string, main: string) {
  if (item.senderThreadId !== sender || !Array.isArray(item.receiverThreadIds)) return;
  const ids = new Set<string>();
  for (const id of item.receiverThreadIds) {
    if (!validThread(id) || id === main || id === sender) return;
    ids.add(id);
  }
  return [...ids];
}

function toolName(item: Fields, started: boolean) {
  switch (item.type) {
    case "commandExecution":
    case "fileChange":
      if (
        started ||
        item.status === "completed" ||
        item.status === "failed" ||
        item.status === "declined" ||
        item.status === "interrupted"
      )
        return item.type;
      break;
    case "dynamicToolCall":
    case "mcpToolCall":
    case "collabAgentToolCall":
      if (
        (started ||
          item.status === "completed" ||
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

function stepStatus(item: Fields) {
  if (item.status === "interrupted" || item.status === "declined") return "stopped";
  return item.status === "failed" ? "failed" : "done";
}

function childStatus(status: unknown): End | undefined {
  if (status === "completed") return "done";
  if (status === "interrupted") return "stopped";
  if (status === "failed") return "failed";
}

function figures(run: Run): Subagent["progress"] {
  if (run.baseline === undefined || (!run.tools.size && run.tokens === undefined)) return null;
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
  #waiting = new Map<string, { spawn: Spawn; report?: Report }>();
  #extraStarts = new Map<string, string | undefined>();
  #extraReceivers = new Map<string, { key: string; sender: string }>();
  #invalid = new Set<string>();
  #calls = new Set<string>();
  #waits = new Map<string, Map<string, string>>();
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
    if (!validThread(threadId) || threadId === this.#main || !isFields(turn) || !validId(turn.id))
      return false;
    return (
      this.#children.get(threadId)?.run.turn === turn.id ||
      this.#candidates.get(threadId)?.run?.turn === turn.id ||
      this.#extraStarts.get(threadId) === turn.id ||
      this.#seen.has(JSON.stringify([threadId, turn.id]))
    );
  }

  #remember(history: Set<string>, key: string) {
    history.add(key);
    if (history.size > maxEarlyNotifications) history.delete(history.values().next().value!);
  }

  exclude(thread: string) {
    this.#lookup = thread;
  }

  start(main: string, turn: string) {
    this.#main = main;
    this.#turn = turn;
  }

  resumed() {
    if (!this.#waits.size) return;
    this.#waits.clear();
    this.#refreshWaits();
  }

  #awaited(id: string, run: Run) {
    for (const targets of this.#waits.values()) if (targets.get(id) === run.turn) return true;
    return false;
  }

  #refreshWaits() {
    for (const [id, child] of this.#children) {
      const awaited = !child.run.end && this.#awaited(id, child.run);
      if (awaited === !!child.content.awaited) continue;
      const { awaited: _previous, ...content } = child.content;
      child.content = awaited ? { ...content, awaited } : content;
      this.#change(child);
    }
  }

  finish() {
    this.resumed();
    for (const child of this.#children.values())
      if (child.activity && child.parentTurn === this.#turn && !child.run.turn && !child.run.end)
        this.#end(child.run, "stopped", child);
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
    this.#waits.clear();
    this.#spawns.clear();
    this.#waiting.clear();
    this.#extraStarts.clear();
    this.#extraReceivers.clear();
    this.#invalid.clear();
    this.#candidates.clear();
  }

  close() {
    this.#reset();
    for (const child of this.#children.values()) child.updates.cancel();
    this.#children.clear();
    this.#seen.clear();
  }

  get background(): BackgroundWork[] {
    const works: BackgroundWork[] = [];
    for (const { key, run, parentTurn, content } of this.#children.values()) {
      if (run.end || (this.#turn && parentTurn === this.#turn)) continue;
      works.push({
        key,
        kind: "subagent",
        subagent: key,
        text:
          this.clean.line(content.description || content.name || "", maxBackgroundTextLength) ||
          "A subagent",
        since: run.start,
        canStop: false,
      });
    }
    return works;
  }

  get clean() {
    return this.#sink.clean;
  }

  collaboration(item: Fields) {
    return { ids: new Set(receivers(item, this.#main, this.#main)), scrub: this.#scrubber(item) };
  }

  #scrubber(item: Fields) {
    const receivers = new Set(Array.isArray(item.receiverThreadIds) ? item.receiverThreadIds : []);
    return (value: string) => {
      const clean = this.#sink.clean.whole(value);
      const text = this.#sink.scrubChild?.(clean) ?? clean;
      return text.replace(/[A-Za-z0-9_-]+/gu, (word) =>
        word === this.#main ||
        word === this.#turn ||
        word === item.id ||
        word === item.senderThreadId ||
        receivers.has(word) ||
        this.#children.has(word) ||
        this.#candidates.has(word) ||
        this.#waiting.has(word) ||
        this.#extraReceivers.has(word) ||
        this.#omitted.has(word)
          ? "…"
          : word,
      );
    };
  }

  #text(value: string, limit: number, scrub: (text: string) => string) {
    return structuredClone(this.#sink.clean.line(scrub(value), limit).replace(/\p{Cs}/gu, " "));
  }

  #result(item: Fields, thread: string, scrub: (text: string) => string): Report | undefined {
    if (!isFields(item.agentsStates)) return;
    const state = item.agentsStates[thread];
    if (
      !isFields(state) ||
      state.status !== "completed" ||
      typeof state.message !== "string" ||
      codexMarks(state.message)
    )
      return;
    return this.#report(state.message, scrub);
  }

  #report(message: string, scrub: (text: string) => string) {
    if (message === "") return;
    const text = this.clean
      .lines(scrub(readableReport(message)), limits.result + 1)
      .replace(/\p{Cs}/gu, " ");
    const result = this.#sink.clean.cut(text, limits.result);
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

  #reject(id: string) {
    this.#sink.requests?.forgetChild(id);
    if (this.#turn && this.#invalid.size < maxEarlyNotifications) this.#invalid.add(id);
    this.#candidates.delete(id);
    this.#waiting.delete(id);
    this.#extraStarts.delete(id);
    this.#extraReceivers.delete(id);
  }

  #threadStarted(thread: Fields) {
    const { id, parentThreadId: parent, source } = thread;
    if (!validThread(id) || id === this.#main || id === this.#lookup || this.#invalid.has(id))
      return;
    const child = this.#children.get(id);
    const details = isFields(source) ? source.subAgent : undefined;
    const spawn =
      isFields(details) && isFields(details.thread_spawn) ? details.thread_spawn : undefined;
    const known =
      child?.parent ??
      this.#candidates.get(id)?.parent ??
      this.#waiting.get(id)?.spawn.sender ??
      this.#extraReceivers.get(id)?.sender;
    if (
      !validThread(parent) ||
      parent === id ||
      (known !== undefined && known !== parent) ||
      (source !== undefined && spawn?.parent_thread_id !== parent)
    )
      return this.#reject(id);
    if (this.#invalid.size >= maxEarlyNotifications) return;
    if (parent === this.#main) this.#sink.requests?.child(id);
    const name = [
      thread.agentRole,
      spawn?.agent_role,
      thread.agentNickname,
      spawn?.agent_nickname,
      thread.name,
    ].find((s): s is string => typeof s === "string" && !!s.trim());
    if (child) {
      if (name && !child.content.name && child.parent === parent && !child.reused) {
        child.content = {
          ...child.content,
          name: this.#text(name, limits.name, this.#scrubber({ senderThreadId: id })),
        };
        this.#change(child);
      }
      return;
    }
    const candidate = this.#candidate(id);
    if (!candidate) return;
    candidate.parent = structuredClone(parent);
    if (name)
      candidate.name = this.#text(name, limits.name, this.#scrubber({ senderThreadId: id }));
  }

  activity(item: Fields, itemId: string) {
    const { agentThreadId: id, kind, agentPath, model } = item;
    if (
      !validThread(id) ||
      id === this.#main ||
      id === this.#lookup ||
      (kind !== "started" && kind !== "completed")
    )
      return this.#sink.drop("an invalid subagent activity from Codex");
    const child = this.#children.get(id);
    const candidate = this.#candidates.get(id);
    const waiting = this.#waiting.get(id);
    if (
      this.#invalid.has(id) ||
      this.#omitted.has(id) ||
      candidate?.ambiguous ||
      (candidate?.parent && candidate.parent !== this.#main) ||
      (waiting && waiting.spawn.sender !== this.#main) ||
      (child && child.parent !== this.#main)
    )
      return;
    if (child && child.parentTurn !== this.#turn) {
      if (kind === "started") this.#sink.requests?.child(id);
      return;
    }
    if (kind === "completed") {
      if (child) this.#announceEnd(id, child, itemId);
      else {
        const pending = this.#candidate(id);
        if (pending) pending.completionId = itemId;
      }
      return;
    }
    const scrub = this.#scrubber({ senderThreadId: id });
    const segment =
      typeof agentPath === "string" ? agentPath.slice(agentPath.lastIndexOf("/") + 1) : "";
    const name = segment.trim()
      ? this.#text(segment, limits.name, scrub)
      : (child?.content.name ?? candidate?.name ?? null);
    const description =
      typeof model === "string"
        ? this.#text(model, limits.description, scrub)
        : (child?.content.description ?? "");
    const modelLabel = typeof model === "string" && this.#text(model, limits.lastTool, scrub);
    if (child) {
      child.activity = true;
      if (child.run.turn && !child.run.end) this.#authorise(id, child.run.turn);
      if (
        (!child.report && child.run.final) ||
        child.content.name !== name ||
        child.content.description !== description
      ) {
        child.content = {
          ...child.content,
          name,
          description,
          ...(modelLabel && { model: modelLabel }),
        };
        this.#change(child);
      }
      return;
    }
    if (waiting) this.#matched(waiting.spawn);
    this.#waiting.delete(id);
    this.#candidates.delete(id);
    const run: Run = candidate?.run ??
      candidate?.completion ?? {
        turn: "",
        start: this.#clock.now(),
        tools: new Set<string>(),
        baseline: 0,
      };
    if (run.turn && !run.end) this.#authorise(id, run.turn);
    if (run.end) this.#remember(this.#seen, JSON.stringify([id, run.turn]));
    const report = candidate?.report;
    this.#publish(
      id,
      run,
      this.#main,
      {
        name,
        description,
        depth: 1,
        task: waiting?.spawn.task,
        ...(modelLabel && { model: modelLabel }),
      },
      undefined,
      waiting?.report ?? (report?.sender === this.#main ? report.value : undefined) ?? run.final,
    );
    const announced = this.#children.get(id);
    if (announced) {
      announced.activity = true;
      if (candidate?.completionId) this.#announceEnd(id, announced, candidate.completionId);
      this.#pairNested(id);
    }
  }

  lateCompletion(id: unknown, parentTurn: string, itemId: string) {
    if (!validThread(id)) return;
    const child = this.#children.get(id);
    if (child && child.parent === this.#main && child.parentTurn === parentTurn)
      this.#announceEnd(id, child, itemId);
  }

  #announceEnd(thread: string, child: Child, itemId: string) {
    const prefix = "subagent-completed-";
    const turn = itemId.startsWith(prefix) ? itemId.slice(prefix.length) : undefined;
    if (child.run.turn) {
      if ((child.reused === "same-turn" || turn !== undefined) && turn !== child.run.turn) return;
    } else if (validId(turn)) {
      child.run.turn = structuredClone(turn);
      this.#remember(this.#seen, JSON.stringify([thread, turn]));
    }
    child.activity = true;
    if (child.run.end) {
      if (!child.report && child.run.final) this.#change(child);
      return;
    }
    child.run.announcedEnd = true;
    this.#end(child.run, "done", child);
  }

  foreignRoot({ threadId, turn }: Fields) {
    if (
      !validThread(threadId) ||
      threadId === this.#main ||
      !isFields(turn) ||
      turn.rootTurnId == null
    )
      return false;
    const child = this.#children.get(threadId);
    const root = child && child.run.turn === turn.id ? child.parentTurn : this.#turn;
    return root !== undefined && turn.rootTurnId !== root;
  }

  #finalAnswer(items: unknown, thread: string) {
    if (!Array.isArray(items)) return;
    for (let i = items.length - 1; i >= 0; i--) {
      const item: unknown = items[i];
      if (
        isFields(item) &&
        item.type === "agentMessage" &&
        item.phase === "final_answer" &&
        typeof item.text === "string" &&
        !codexMarks(item.text)
      ) {
        return this.#report(item.text, this.#scrubber({ senderThreadId: thread }));
      }
    }
  }

  #turnCompleted(thread: string, turn: Fields, run?: Run, child?: Child) {
    if (!validId(turn.id)) return;
    const status = childStatus(turn.status);
    if (!status) return;
    if (!run) {
      if (this.#seen.has(JSON.stringify([thread, turn.id])) || this.#omitted.has(thread)) return;
      const candidate = this.#candidate(thread);
      if (!candidate) return;
      candidate.completion ??= {
        turn: structuredClone(turn.id),
        start: this.#clock.now(),
        tools: new Set(),
      };
      run = candidate.completion;
      if (run.turn !== turn.id) candidate.ambiguous = true;
    }
    if (!run.turn && child?.activity) {
      run.turn = structuredClone(turn.id);
      this.#remember(this.#seen, JSON.stringify([thread, run.turn]));
    }
    if (turn.id !== run.turn) return;
    if (run.end && !run.announcedEnd && (run.end.status !== "done" || status !== "done")) return;
    if (status === "done" && !run.final) {
      run.final = this.#finalAnswer(turn.items, thread);
      if (child?.activity && !child.report && run.final && run.end) this.#change(child);
    }
    if (run.announcedEnd && run.end && child && status !== "done") {
      run.end.status = status;
      this.#change(child);
    }
    run.announcedEnd = false;
    this.#end(run, status, child);
  }

  observe(method: string, params: Fields) {
    const { threadId, thread, turn, turnId, item } = params;
    if (method === "thread/started" && isFields(thread)) return this.#threadStarted(thread);
    if (!validThread(threadId) || threadId === this.#main || threadId === this.#lookup) return;
    const child = this.#children.get(threadId);
    if (this.#invalid.has(threadId) && (!child || method === "turn/started")) return;
    if (
      method === "turn/started" &&
      isFields(turn) &&
      validId(turn.id) &&
      turn.status === "inProgress"
    ) {
      const key = JSON.stringify([threadId, turn.id]);
      if (!child && !this.#turn) return;
      if (child || this.#sink.requests?.active(threadId, turn.id)) this.#remember(this.#seen, key);
      const run: Run = {
        turn: structuredClone(turn.id),
        start: this.#clock.now(),
        tools: new Set(),
        baseline: child ? child.run.total : 0,
      };
      if (child) {
        if (!child.run.turn && child.parentTurn === this.#turn) {
          child.run.turn = run.turn;
          if (!child.run.end) this.#authorise(threadId, run.turn);
          return;
        }
        this.#end(child.run, "stopped", child);
        const root = validId(turn.rootTurnId) ? structuredClone(turn.rootTurnId) : undefined;
        return this.#publish(threadId, run, child.parent, child.content, child, undefined, root);
      }
      if (this.#omitted.has(threadId) || this.#invalid.size >= maxEarlyNotifications) return;
      if (this.#extraReceivers.has(threadId)) {
        this.#authorise(threadId, run.turn);
        return this.#omit(threadId);
      }
      if (this.#extraStarts.has(threadId)) return this.#reject(threadId);
      const waiting = this.#waiting.get(threadId);
      const candidate =
        this.#candidates.get(threadId) ??
        (waiting && this.#starter(waiting.spawn) ? {} : this.#candidate(threadId));
      if (!candidate) {
        if (this.#extraStarts.size < maxEarlyNotifications)
          this.#extraStarts.set(threadId, run.turn);
        return;
      }
      if (candidate.run) candidate.ambiguous = true;
      if (candidate.completion?.turn === run.turn) candidate.run = candidate.completion;
      else {
        candidate.run = run;
        if (candidate.completion) {
          delete candidate.report;
          delete waiting?.report;
          delete candidate.completionId;
        }
      }
      delete candidate.completion;
      return this.#pair(threadId, candidate);
    }
    if (
      this.#extraStarts.has(threadId) &&
      (method === "thread/closed" ||
        (method === "turn/completed" &&
          isFields(turn) &&
          turn.id === this.#extraStarts.get(threadId)))
    )
      this.#extraStarts.set(threadId, undefined);
    const run = child?.run ?? this.#candidates.get(threadId)?.run;
    if (method === "turn/completed" && isFields(turn))
      return this.#turnCompleted(threadId, turn, run, child);
    if (!run) return;
    if (run.end) {
      if (
        method === "item/completed" &&
        turnId === run.turn &&
        isFields(item) &&
        validId(item.id) &&
        toolName(item, false) &&
        run.steps?.finish(item.id, stepStatus(item)) &&
        child
      )
        this.#change(child);
      return;
    }
    if (method === "thread/closed") return this.#end(run, "stopped", child);
    if (turnId !== run.turn) return;
    if (method === "thread/tokenUsage/updated" && isFields(params.tokenUsage)) {
      const total = params.tokenUsage.total;
      if (!isFields(total) || !codexCounts(total) || typeof total.totalTokens !== "number") return;
      if (total.totalTokens < (run.baseline ?? 0) || total.totalTokens <= (run.total ?? -1)) return;
      run.total = total.totalTokens;
      if (run.baseline === undefined) return;
      run.tokens = total.totalTokens - run.baseline;
    } else if (
      (method === "item/completed" || method === "item/started") &&
      isFields(item) &&
      validId(item.id)
    ) {
      if (item.type === "collabAgentToolCall")
        this.call(threadId, turnId, item, method === "item/completed");
      if (run.tools.has(item.id)) return;
      const started = method === "item/started";
      const tool = toolName(item, started);
      if (!tool) return;
      const scrub = this.#scrubber({
        senderThreadId: threadId,
        receiverThreadIds: [item.id, turnId],
      });
      const label = this.#text(stepLabel(tool, item), limits.lastTool, scrub);
      const steps = (run.steps ??= new SubagentSteps());
      const added = steps.start(structuredClone(item.id), label);
      if (started) {
        if (added && child) child.updates.update(() => this.#change(child));
        return;
      }
      steps.finish(item.id, stepStatus(item));
      if (run.tools.size < maxOpenItems) {
        run.tools.add(structuredClone(item.id));
        run.lastTool = this.#text(
          tool,
          limits.lastTool,
          this.#scrubber({ senderThreadId: threadId }),
        );
      }
    } else return;
    if (child) child.updates.update(() => this.#change(child));
  }

  call(
    sender: string,
    turn: string,
    item: Fields,
    complete: boolean,
    show?: Show,
    published = false,
  ): boolean {
    if (!validId(item.id)) return false;
    const key = JSON.stringify([sender, turn, item.id]);
    if (this.#calls.has(key)) return true;
    const ids = receivers(item, sender, this.#main);
    const held = this.#spawns.get(key);
    if (held && item.tool !== "spawnAgent") {
      this.#spawns.delete(key);
      held.show?.();
      this.#remember(this.#calls, key);
      return true;
    }
    if (item.tool !== "spawnAgent") {
      if (ids && (item.tool === "wait" || item.tool === "closeAgent" || item.tool === "sendInput"))
        this.#reports(key, sender, item, ids, complete);
      return false;
    }
    if (!this.#turn) return false;
    const room = !published && (held !== undefined || this.#spawns.size < maxSubagents);
    const spawn: Spawn = held ?? {
      key,
      sender,
      turn,
      receivers: [],
      description: "",
      matched: false,
    };
    const scrub = this.#scrubber(item);
    if (!complete) {
      if (held) return true;
      if (!room || !ids || ids.length > maxSubagents || item.status !== "inProgress") return false;
      spawn.show = show;
      spawn.receivers = ids;
      if (typeof item.prompt === "string") {
        spawn.description = this.#text(item.prompt, limits.description, scrub);
        spawn.task = this.clean.lines(scrub(item.prompt), limits.task).replace(/\p{Cs}/gu, " ");
      }
      this.#spawns.set(key, spawn);
      return true;
    }
    this.#remember(this.#calls, key);
    const start = spawn.show;
    spawn.show = () => {
      start?.();
      show?.();
    };
    if (
      this.#invalid.size >= maxEarlyNotifications ||
      !ids?.length ||
      item.status !== "completed" ||
      spawn.receivers.some((id) => !ids.includes(id))
    ) {
      this.#spawns.delete(key);
      spawn.show();
      return true;
    }
    if (typeof item.prompt === "string") {
      spawn.description = this.#text(item.prompt, limits.description, scrub);
      spawn.task = this.clean.lines(scrub(item.prompt), limits.task).replace(/\p{Cs}/gu, " ");
    }
    spawn.receivers = [];
    if (room) this.#spawns.set(key, spawn);
    const verified = this.#starter(spawn);
    for (const id of ids) {
      const existing = this.#children.get(id);
      if (existing?.activity && existing.parentTurn === turn && existing.parent === sender) {
        this.#matched(spawn);
        if (!existing.content.task && spawn.task) {
          existing.content = { ...existing.content, task: spawn.task };
          this.#change(existing);
        }
      }
      if (
        id === this.#lookup ||
        this.#children.has(id) ||
        this.#omitted.has(id) ||
        this.#invalid.has(id)
      )
        continue;
      const candidate = this.#candidates.get(id);
      if (
        candidate?.ambiguous ||
        (candidate?.parent && candidate.parent !== sender) ||
        this.#waiting.has(id) ||
        this.#extraReceivers.has(id)
      ) {
        this.#reject(id);
        continue;
      }
      if (verified && this.#extraStarts.has(id)) {
        const active = this.#extraStarts.get(id);
        if (active) this.#authorise(id, active);
        this.#omit(id, spawn);
        continue;
      }
      if (verified && candidate?.run && !published) {
        this.#pair(id, candidate, { spawn, report: this.#result(item, id, scrub) });
        continue;
      }
      if (!room || this.#waiting.size >= maxSubagents) {
        if (verified && this.#extraReceivers.size < maxEarlyNotifications) {
          this.#extraReceivers.set(id, { key, sender });
          if (candidate?.run) {
            if (!candidate.run.end) this.#authorise(id, candidate.run.turn);
            this.#omit(id, spawn);
          }
        }
        continue;
      }
      this.#waiting.set(id, { spawn, report: this.#result(item, id, scrub) });
    }
    return room || (spawn.matched && !published);
  }

  #reports(key: string, sender: string, item: Fields, ids: string[], complete: boolean) {
    if (!complete) {
      if (!this.#targets.has(key) && this.#targets.size < maxOpenItems) {
        const runs = new Map<string, string>();
        for (const id of ids) {
          const child = this.#children.get(id);
          if (child?.parent === sender) runs.set(id, child.run.turn);
          const candidate = this.#candidates.get(id);
          const early = candidate?.run ?? candidate?.completion;
          if (early) runs.set(id, early.turn);
        }
        this.#targets.set(key, runs);
        if (item.tool === "wait" && sender === this.#main) {
          this.#waits.set(key, runs);
          this.#refreshWaits();
        }
      }
      return;
    }
    const runs = this.#targets.get(key);
    this.#targets.delete(key);
    if (this.#waits.delete(key)) this.#refreshWaits();
    this.#remember(this.#calls, key);
    if (item.status !== "completed") return;
    const scrub = this.#scrubber(item);
    for (const id of ids) {
      const child = this.#children.get(id);
      if (!child) {
        const candidate = this.#candidates.get(id);
        const run = candidate?.run ?? candidate?.completion;
        if (
          candidate &&
          run?.end &&
          (!runs || runs.get(id) === run.turn) &&
          !candidate.report &&
          (sender === this.#main || this.#children.has(sender))
        ) {
          const value = this.#result(item, id, scrub);
          if (value) candidate.report = { sender, value };
        }
        continue;
      }
      if (
        child.parent !== sender ||
        child.report ||
        (runs ? runs.get(id) !== child.run.turn : child.reused) ||
        (child.reused && !child.run.end)
      )
        continue;
      const report = this.#result(item, id, scrub);
      if (!report || report.result === child.previousResult) continue;
      child.report = report;
      if (child.run.end) this.#change(child);
    }
  }

  #starter(spawn: Spawn) {
    return spawn.sender === this.#main
      ? spawn.turn === this.#turn
      : this.#children.get(spawn.sender)?.run.turn === spawn.turn;
  }

  #matched(spawn: Spawn) {
    spawn.matched = true;
    this.#spawns.delete(spawn.key);
    spawn.show = undefined;
  }

  #omit(id: string, spawn?: Spawn) {
    const key = this.#extraReceivers.get(id)?.key;
    const match = spawn ?? (key && this.#spawns.get(key));
    if (match) this.#matched(match);
    this.#extraReceivers.delete(id);
    this.#extraStarts.delete(id);
    if (this.#omitted.size < maxEarlyNotifications) this.#omitted.add(id);
  }

  #authorise(id: string, turn: string) {
    this.#remember(this.#seen, JSON.stringify([id, turn]));
    this.#sink.requests?.paired(id, turn);
  }

  #pair(id: string, candidate: Candidate, pending = this.#waiting.get(id)) {
    const { run, parent, name, report } = candidate;
    if (!pending || !run || candidate.ambiguous) return;
    const { spawn } = pending;
    if ((parent && parent !== spawn.sender) || !this.#starter(spawn)) return;
    const starter = this.#children.get(spawn.sender);
    this.#matched(spawn);
    this.#waiting.delete(id);
    this.#candidates.delete(id);
    if (!run.end) this.#authorise(id, run.turn);
    else this.#remember(this.#seen, JSON.stringify([id, run.turn]));
    this.#publish(
      id,
      run,
      spawn.sender,
      {
        name: name ?? null,
        description: this.#scrubber({ senderThreadId: id })(spawn.description),
        task: spawn.task && this.#scrubber({ senderThreadId: id })(spawn.task),
        depth: Math.min(limits.depth, (starter?.content.depth ?? 0) + 1),
      },
      undefined,
      pending.report ?? (report?.sender === spawn.sender ? report.value : undefined),
    );
    const child = this.#children.get(id);
    if (child && candidate.completionId && spawn.sender === this.#main)
      this.#announceEnd(id, child, candidate.completionId);
    this.#pairNested(id);
  }

  #pairNested(id: string) {
    for (const [nested, waiting] of this.#waiting) {
      const early = this.#candidates.get(nested);
      if (waiting.spawn.sender === id && early) this.#pair(nested, early);
    }
  }

  #publish(
    id: string,
    run: Run,
    parent: string,
    details: Pick<Subagent, "name" | "description" | "depth" | "task" | "model">,
    old?: Child,
    report?: Report,
    parentTurn = this.#turn,
  ) {
    if (this.#turn && (this.#created >= maxSubagents || (!old && !this.#makeRoom()))) {
      return this.#omit(id);
    }
    const child: Child = {
      key: !this.#turn && old ? old.key : randomUUID(),
      run,
      parent,
      report,
      parentTurn,
      activity: old?.activity,
      reused: old && (old.parentTurn === parentTurn ? "same-turn" : "other-turn"),
      previousResult: old?.report?.result ?? old?.previousResult,
      updates: new SubagentProgress(this.#clock),
      content: {
        kind: "subagent",
        name: details.name,
        description: details.description,
        ...(details.model && { model: details.model }),
        ...(details.task && !old && { task: details.task }),
        ...(this.#awaited(id, run) && { awaited: true }),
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
    if (run.end || run.steps || figures(run)) child.updates.update(() => this.#change(child));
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
    if (child.activity && run.final) child.report ??= run.final;
    const { awaited, ...rest } = content;
    child.content = {
      ...rest,
      ...(!run.end && awaited && { awaited }),
      ...run.steps?.snapshot(!!run.end, this.#scrubber({})),
      progress: figures(run),
      ...run.end,
      ...(run.end && child.report),
      ...(run.end?.status === "failed" && { error: "The subagent failed" }),
    };
    this.#sink.report({ type: "item-changed", key: child.key, content: child.content });
  }
}
