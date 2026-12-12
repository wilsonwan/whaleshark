import { subagentLimits as limits, type Subagent } from "@whaleshark/protocol";
import type { AdapterEvent, SubagentStop } from "./adapter.ts";
import { cutString } from "./item-size.ts";
import { maxSubagents, omittedSubagents, SubagentProgress } from "./subagent-progress.ts";
import { systemSessionClock, type SessionClock } from "./timeline.ts";

type Fields = Readonly<Record<string, unknown>>;
type End = Exclude<Subagent["status"], "running">;
type Report = Pick<Subagent, "result" | "resultCut">;
type ToolEnd = Report & { failed: boolean };
type PendingCall = { show: () => void; end?: ToolEnd };
type Stop = {
  accepted: boolean;
  confirmed: boolean;
  finish: (success: boolean) => void;
};

interface Task {
  key: string;
  run?: string;
  resumed: boolean;
  tool?: string;
  background: boolean;
  started: number;
  content: Subagent;
  progress: SubagentProgress;
  notified: boolean;
  toolEnd?: ToolEnd;
  patchError?: string;
  stop?: Stop;
}

export function boundedId(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 && value.length <= 256 ? value : undefined;
}

function object(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function count(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function display(value: unknown, limit: number): string | null {
  return typeof value === "string" ? cutString(value.replace(/\p{Cc}/gu, " "), limit) : null;
}

function reportOf(value: string): Report {
  const text = value.replace(/\p{Cc}/gu, " ");
  const result = cutString(text, limits.result);
  return { result, resultCut: result !== text };
}

const failedStop: SubagentStop = {
  outcome: "failed",
  text: "Claude Code could not stop the subagent",
};

export class ClaudeCodeTasks {
  #report: (event: AdapterEvent) => void;
  #clock: SessionClock;
  #tasks = new Map<string, Task>();
  #calls = new Map<string, PendingCall>();
  #pairs = new Map<string, Task>();
  #created = 0;
  #omitted = 0;
  #serial = 0;

  constructor(report: (event: AdapterEvent) => void, clock: SessionClock = systemSessionClock) {
    this.#report = report;
    this.#clock = clock;
  }

  hold(tool: string, show: () => void): boolean {
    if (this.#pairs.has(tool)) return true;
    if (this.#calls.size >= maxSubagents) return false;
    this.#calls.set(tool, { show });
    return true;
  }

  toolResult(tool: string, text: string, failed: boolean, show: () => void): void {
    const end = { ...reportOf(text), failed };
    const task = this.#pairs.get(tool);
    if (task) task.toolEnd = end;
    else {
      const pending = this.#calls.get(tool);
      if (!pending) return show();
      const start = pending.show;
      pending.show = () => {
        start();
        show();
      };
      pending.end = end;
    }
  }

  message(message: Fields, inTurn: boolean, alreadyShown: boolean): void {
    const id = boundedId(message.task_id);
    const run = boundedId(message.run_id);
    const tool = boundedId(message.tool_use_id);
    if (
      !id ||
      (message.run_id !== undefined && !run) ||
      (message.tool_use_id !== undefined && !tool)
    )
      return;
    const current = this.#tasks.get(id);
    if (message.subtype === "task_started") {
      return this.#start(message, { id, run, tool, current, inTurn, alreadyShown });
    }
    if (!current || (run ? run !== current.run : current.resumed) || current.notified) return;
    if (tool && current.tool && current.tool !== tool) return;
    const { usage, patch, status } = message;
    switch (message.subtype) {
      case "task_progress": {
        if (
          current.content.status !== "running" ||
          !object(usage) ||
          !count(usage.total_tokens) ||
          !count(usage.tool_uses)
        )
          return;
        current.content = {
          ...current.content,
          progress: {
            tokens: usage.total_tokens,
            toolUses: usage.tool_uses,
            lastTool: display(message.last_tool_name, limits.lastTool),
            summary: display(message.summary, limits.summary),
          },
        };
        current.progress.update(() => this.#change(current));
        break;
      }
      case "task_updated": {
        if (!object(patch) || current.content.status !== "running") return;
        if (typeof patch.is_backgrounded === "boolean") current.background = patch.is_backgrounded;
        if (patch.status === "failed") {
          current.patchError = display(patch.error, limits.error) || undefined;
          this.#end(current, "failed");
        } else if (patch.status === "completed") this.#end(current, "done");
        else if (patch.status === "killed") this.#end(current, "stopped");
        break;
      }
      case "task_notification": {
        return this.#notification(current, status, message.summary, usage);
      }
    }
  }

  #start(
    message: Fields,
    {
      id,
      run,
      tool,
      current,
      inTurn,
      alreadyShown,
    }: {
      id: string;
      run?: string;
      tool?: string;
      current?: Task;
      inTurn: boolean;
      alreadyShown: boolean;
    },
  ): void {
    if (
      message.task_type !== "local_agent" &&
      !(
        message.task_type === undefined &&
        typeof message.subagent_type === "string" &&
        message.subagent_type.length > 0
      )
    )
      return;
    if (typeof message.description !== "string" || (!inTurn && !current)) return;
    if (current && (!run || !current.run || run <= current.run)) return;
    if (tool && this.#pairs.has(tool) && this.#pairs.get(tool) !== current) return;
    if (alreadyShown || this.#created >= maxSubagents || (!current && !this.#makeRoom())) {
      this.#omitted++;
      return;
    }
    if (current) {
      this.#end(current, "stopped");
      current.stop?.finish(false);
      this.#tasks.delete(id);
    }
    const depth = message.spawn_depth;
    const pending = tool ? this.#calls.get(tool) : undefined;
    const task: Task = {
      key: !inTurn && current ? current.key : `subagent/${++this.#serial}`,
      run,
      resumed: !!current,
      tool,
      background: message.is_backgrounded === true,
      started: this.#clock.now(),
      progress: new SubagentProgress(this.#clock),
      notified: false,
      toolEnd: pending?.end,
      content: {
        kind: "subagent",
        name: display(message.subagent_type, limits.name) || null,
        description: display(message.description, limits.description) ?? "",
        depth: count(depth) && depth > 0 ? Math.min(limits.depth, depth) : null,
        status: "running",
        progress: null,
        result: null,
        resultCut: false,
        duration: null,
      },
    };
    this.#tasks.set(id, task);
    this.#created++;
    if (tool) {
      this.#calls.delete(tool);
      this.#pairs.set(tool, task);
    }
    this.#report({
      type: inTurn ? "item-added" : "item-changed",
      key: task.key,
      content: task.content,
    });
  }

  #notification(current: Task, status: unknown, summary: unknown, usage: unknown): void {
    if (status !== "completed" && status !== "failed" && status !== "stopped") return;
    const content = current.content;
    const progress = content.progress;
    let figures = progress;
    let duration = content.duration;
    if (
      object(usage) &&
      count(usage.total_tokens) &&
      count(usage.tool_uses) &&
      count(usage.duration_ms)
    ) {
      figures = {
        tokens: usage.total_tokens,
        toolUses: usage.tool_uses,
        lastTool: progress?.lastTool ?? null,
        summary: progress?.summary ?? null,
      };
      duration = usage.duration_ms;
    }
    current.notified = true;
    current.content = { ...content, progress: figures, duration };
    this.#end(
      current,
      status === "completed" ? "done" : status,
      typeof summary === "string" ? reportOf(summary) : { result: null, resultCut: false },
    );
    const stop = current.stop;
    if (stop) {
      stop.confirmed = status === "stopped" && current.content.status === "stopped";
      if (!stop.confirmed || stop.accepted) stop.finish(stop.confirmed);
    }
  }

  #makeRoom(): boolean {
    if (this.#tasks.size < maxSubagents) return true;
    for (const [id, task] of this.#tasks) {
      if (task.content.status === "running") continue;
      task.stop?.finish(false);
      this.#tasks.delete(id);
      return true;
    }
    return false;
  }

  #change(task: Task): void {
    this.#report({ type: "item-changed", key: task.key, content: task.content });
  }

  #end(task: Task, end: End, report?: Report): void {
    const content = task.content;
    if (content.status !== "running" && !report) return;
    task.progress.cancel();
    const status = content.status === "running" ? end : content.status;
    task.content = {
      ...content,
      status,
      duration: content.duration ?? Math.max(0, this.#clock.now() - task.started),
      ...(report && { result: report.result, resultCut: report.resultCut }),
      ...(status === "failed" && {
        error: task.patchError ?? (display(report?.result, limits.error) || "The subagent failed"),
      }),
    };
    this.#change(task);
    if (status !== "stopped") task.stop?.finish(false);
  }

  stop(key: string, request: (id: string) => Promise<void>): Promise<SubagentStop> {
    for (const [id, task] of this.#tasks) {
      if (task.key !== key || task.content.status !== "running" || task.stop) continue;
      return new Promise((resolve) => {
        const timer = this.#clock.setTimeout(() => stop.finish(false), 10_000);
        const stop: Stop = {
          accepted: false,
          confirmed: false,
          finish: (success) => {
            if (task.stop !== stop) return;
            task.stop = undefined;
            this.#clock.clearTimeout(timer);
            resolve(success ? { outcome: "stopped" } : failedStop);
          },
        };
        task.stop = stop;
        try {
          request(id).then(
            () => {
              stop.accepted = true;
              if (stop.confirmed) stop.finish(true);
            },
            () => stop.finish(false),
          );
        } catch {
          stop.finish(false);
        }
      });
    }
    return Promise.resolve(failedStop);
  }

  endTurn(interrupted: boolean): void {
    for (const pending of this.#calls.values()) pending.show();
    for (const task of this.#tasks.values()) {
      if (!task.background && !task.notified && task.toolEnd) {
        this.#end(task, task.toolEnd.failed ? "failed" : "done", task.toolEnd);
        task.toolEnd = undefined;
      } else if (interrupted || !task.background) this.#end(task, "stopped");
    }
    if (this.#omitted) this.#report(omittedSubagents(this.#omitted));
    this.#calls.clear();
    this.#pairs.clear();
    this.#created = 0;
    this.#omitted = 0;
  }

  close(): void {
    this.endTurn(true);
    for (const task of this.#tasks.values()) task.stop?.finish(false);
    this.#tasks.clear();
  }
}
