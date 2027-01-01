import { subagentLimits as limits, type Subagent } from "@whaleshark/protocol";
import type { AdapterEvent, SubagentStop } from "./adapter.ts";
import { fitsText, type TextCleaner } from "./clean-text.ts";
import { maxSubagents, omittedSubagents, SubagentProgress } from "./subagent-progress.ts";
import { readableReport, stepLabel, SubagentSteps } from "./subagent-steps.ts";
import { systemSessionClock, type SessionClock } from "./timeline.ts";

type Fields = Readonly<Record<string, unknown>>;
type End = Exclude<Subagent["status"], "running">;
type Report = Pick<Subagent, "result" | "resultCut">;
type ToolEnd = Report & { failed: boolean };
type PendingCall = { show: () => void; end?: ToolEnd; prompt?: string; parent?: string };
type Stop = {
  accepted: boolean;
  confirmed: boolean;
  finish: (success: boolean) => void;
};

interface Task {
  key: string;
  id: string;
  previousTool?: string;
  run?: string;
  resumed: boolean;
  tool?: string;
  background: boolean;
  started: number;
  content: Subagent;
  progress: SubagentProgress;
  output?: string;
  steps: SubagentSteps;
  foreground: boolean;
  parent?: string;
  inTurn: boolean;
  notified: boolean;
  toolEnd?: ToolEnd;
  failureText?: string;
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

function withoutIds(value: string, id: string, output?: unknown): string {
  const text = typeof output === "string" && output ? value.replaceAll(output, "…") : value;
  return /^[\w-]+$/u.test(id)
    ? text.replace(/[\w-]+/gu, (part) => (part === id ? "…" : part))
    : text.replaceAll(id, "…");
}

const failedTask = "The subagent failed";

const failedStop: SubagentStop = {
  outcome: "failed",
  text: "Claude Code could not stop the subagent",
};

export class ClaudeCodeTasks {
  #report: (event: AdapterEvent) => void;
  #clock: SessionClock;
  #clean: TextCleaner;
  #tasks = new Map<string, Task>();
  #calls = new Map<string, PendingCall>();
  #pairs = new Map<string, Task>();
  #early = new Map<string, SubagentSteps>();
  #models = new Map<string, string>();
  #created = 0;
  #omitted = 0;
  #serial = 0;

  constructor(
    report: (event: AdapterEvent) => void,
    clean: TextCleaner,
    clock: SessionClock = systemSessionClock,
  ) {
    this.#clean = clean;
    this.#report = report;
    this.#clock = clock;
  }

  #whole(value: string, id: string, output?: unknown): string {
    return withoutIds(this.#clean.whole(value), id, output);
  }

  #display(value: unknown, limit: number, id: string, output?: unknown): string | null {
    return typeof value === "string"
      ? this.#clean.line(this.#whole(value, id, output), limit)
      : null;
  }

  #failure(value: unknown, id: string, output?: unknown): string | undefined {
    if (typeof value !== "string" || !value) return undefined;
    if (value.includes(id) || (typeof output === "string" && output && value.includes(output)))
      return failedTask;
    return this.#display(value, limits.error, id) || undefined;
  }

  #reportOf(value: string): Report {
    const text = this.#clean.whole(readableReport(value));
    return {
      result: this.#clean.lines(text, limits.result),
      resultCut: !fitsText(text, limits.result),
    };
  }

  /** The key of the item of the task with this id. */
  keyOf(id: string, run?: string): string | undefined {
    const task = this.#tasks.get(id);
    if (run && task?.run && task.run !== run) return;
    return task?.key;
  }

  #safe(task: Task, value: string) {
    let text = this.#whole(value, task.id, task.output);
    for (const id of [task.run, task.tool, task.parent]) {
      if (id) text = withoutIds(text, id);
    }
    return text.replace(/\p{Cs}/gu, " ");
  }

  #assignment(task: Task, prompt?: string, parent?: string) {
    task.parent ??= parent;
    if (task.parent) task.foreground = false;
    if (!prompt || task.content.task) return;
    task.content = {
      ...task.content,
      task: this.#clean.lines(this.#safe(task, prompt), limits.task),
    };
  }

  nested(parent: string, blocks: unknown[], assistant: boolean, model?: string | null) {
    const task = this.#pairs.get(parent);
    if (task && this.#tasks.get(task.id) !== task) return;
    let steps = task?.steps ?? this.#early.get(parent);
    if (!steps) {
      if (this.#early.size >= maxSubagents) return;
      steps = new SubagentSteps();
      this.#early.set(parent, steps);
    }
    let changed = false;
    if (model && !task?.content.model) {
      const label = this.#clean.line(model, limits.lastTool);
      if (task) {
        task.content = { ...task.content, model: this.#safe(task, label) };
        changed = true;
      } else this.#models.set(parent, label);
    }
    for (const block of blocks) {
      if (!object(block)) continue;
      if (assistant && block.type === "tool_use" && typeof block.name === "string") {
        const id = boundedId(block.id);
        if (!id) continue;
        const input = object(block.input) ? block.input : {};
        if (block.name === "Agent") this.hold(id, () => {}, input.prompt, parent);
        const label = this.#clean.line(stepLabel(block.name, input), limits.lastTool);
        if (steps.start(id, withoutIds(label, id))) changed = true;
      } else if (!assistant && block.type === "tool_result") {
        const id = boundedId(block.tool_use_id);
        if (id && steps.finish(id, block.is_error === true ? "failed" : "done")) changed = true;
      }
    }
    if (task && changed) {
      if (task.content.status !== "running") this.#change(task);
      else task.progress.update(() => this.#change(task));
    }
  }

  resumed() {
    for (const task of this.#tasks.values()) {
      if (!task.foreground || task.content.status !== "running") continue;
      task.foreground = false;
      this.#change(task);
    }
  }

  hold(tool: string, show: () => void, value?: unknown, parent?: string): boolean {
    const prompt = typeof value === "string" ? this.#clean.lines(value, limits.task) : undefined;
    const task = this.#pairs.get(tool);
    if (task && (task.inTurn || !task.notified)) {
      if ((prompt && !task.content.task) || (parent && !task.parent)) {
        this.#assignment(task, prompt, parent);
        this.#change(task);
      }
      return true;
    }
    if (task) this.#pairs.delete(tool);
    if (this.#calls.size >= maxSubagents) return false;
    this.#calls.set(tool, { show, prompt, parent });
    return true;
  }

  paired(tool: string, parent?: string): boolean {
    const task = this.#pairs.get(tool);
    return !!task && task.parent === parent;
  }

  toolResult(tool: string, text: string, failed: boolean, show?: () => void): void {
    const end = { ...this.#reportOf(text), failed };
    const task = this.#pairs.get(tool);
    if (task) {
      if (task.toolEnd || task.content.status === "stopped") return;
      task.toolEnd = end;
      if (!task.background && (!task.notified || !task.content.result)) {
        if (failed) task.failureText ??= this.#failure(end.result, task.id, task.output);
        this.#end(task, failed ? "failed" : "done", {
          result: this.#safe(task, end.result ?? ""),
          resultCut: end.resultCut,
        });
      }
    } else if (show) {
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
    if (!current || current.notified || (run && run !== current.run)) return;
    if (
      !run &&
      current.resumed &&
      (!tool || tool !== current.tool || tool === current.previousTool)
    )
      return;
    if (tool && current.tool && current.tool !== tool) return;
    if (tool && !current.tool && (alreadyShown || this.#pairs.has(tool))) return;
    if (typeof message.output_file === "string") current.output = message.output_file;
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
        this.#pair(current, tool, inTurn);
        current.content = {
          ...current.content,
          progress: {
            tokens: usage.total_tokens,
            toolUses: usage.tool_uses,
            lastTool: this.#display(
              message.last_tool_name,
              limits.lastTool,
              id,
              message.output_file,
            ),
            summary: this.#display(message.summary, limits.summary, id, message.output_file),
          },
        };
        current.progress.update(() => this.#change(current));
        break;
      }
      case "task_updated": {
        if (!object(patch) || current.content.status !== "running") return;
        this.#pair(current, tool, inTurn);
        if (
          typeof patch.is_backgrounded === "boolean" &&
          current.background !== patch.is_backgrounded
        ) {
          current.background = patch.is_backgrounded;
          if (current.foreground || !current.background) {
            current.foreground = !current.background;
            this.#change(current);
          }
        }
        if (patch.status === "failed") {
          current.failureText = this.#failure(patch.error, id, message.output_file);
          this.#end(current, "failed");
        } else if (patch.status === "completed") this.#end(current, "done");
        else if (patch.status === "killed") this.#end(current, "stopped");
        break;
      }
      case "task_notification": {
        if (status !== "completed" && status !== "failed" && status !== "stopped") return;
        this.#pair(current, tool, inTurn);
        return this.#notification(current, status, message.summary, usage, message.output_file);
      }
    }
  }

  #pair(task: Task, tool: string | undefined, inTurn: boolean): void {
    if (!tool || task.tool) return;
    task.tool = tool;
    if (!inTurn && task.content.status !== "running") return;
    const call = this.#calls.get(tool);
    task.toolEnd = call?.end;
    task.steps = this.#early.get(tool) ?? task.steps;
    this.#early.delete(tool);
    this.#assignment(task, call?.prompt, call?.parent);
    const model = this.#models.get(tool);
    this.#models.delete(tool);
    if (model) task.content = { ...task.content, model: this.#safe(task, model) };
    this.#calls.delete(tool);
    this.#pairs.set(tool, task);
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
    if (current) {
      this.#settle(current, true);
      current.stop?.finish(false);
    }
    if (
      alreadyShown ||
      (tool && this.#pairs.has(tool) && this.#pairs.get(tool) !== current) ||
      (inTurn && this.#created >= maxSubagents) ||
      (!current && !this.#makeRoom())
    ) {
      if (current) {
        current.run = run;
        current.notified = true;
      }
      this.#omitted++;
      return;
    }
    const depth = message.spawn_depth;
    const parentTask = boundedId(message.parent_task_id);
    const parent =
      boundedId(message.parent_tool_use_id) ?? (parentTask && this.#tasks.get(parentTask)?.tool);
    const task: Task = {
      key: !inTurn && current ? current.key : `subagent/${++this.#serial}`,
      run,
      resumed: !!current,
      previousTool: current?.tool,
      id,
      background: message.is_backgrounded === true,
      started: this.#clock.now(),
      progress: new SubagentProgress(this.#clock),
      steps: new SubagentSteps(),
      output: typeof message.output_file === "string" ? message.output_file : undefined,
      foreground:
        inTurn &&
        message.is_backgrounded !== true &&
        !(count(depth) && depth > 1) &&
        !parent &&
        !parentTask,
      parent,
      inTurn,
      notified: false,
      content: {
        kind: "subagent",
        name: this.#display(message.subagent_type, limits.name, id, message.output_file) || null,
        description:
          this.#display(message.description, limits.description, id, message.output_file) ?? "",
        depth: count(depth) && depth > 0 ? Math.min(limits.depth, depth) : null,
        status: "running",
        progress: null,
        result: null,
        resultCut: false,
        duration: null,
      },
    };
    if (inTurn) {
      this.#created++;
      this.#tasks.delete(id);
    }
    this.#tasks.set(id, task);
    this.#pair(task, tool, inTurn);
    this.#snapshot(task);
    if (inTurn)
      this.#report({
        type: "item-added",
        key: task.key,
        content: task.content,
        ...(current && { replacesSubagent: current.key }),
      });
    else this.#change(task);
    if (task.toolEnd && !task.background) this.#settle(task, false);
  }

  #notification(
    current: Task,
    status: "completed" | "failed" | "stopped",
    summary: unknown,
    usage: unknown,
    output: unknown,
  ): void {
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
    if (typeof summary === "string") summary = readableReport(summary);
    if (status === "failed" || content.status === "failed")
      current.failureText = this.#failure(current.failureText ?? summary, current.id, output);
    current.content = { ...content, progress: figures, duration };
    this.#end(
      current,
      status === "completed" ? "done" : status,
      typeof summary === "string"
        ? this.#reportOf(
            this.#safe(current, status === "failed" ? summary.replaceAll("\n", " ") : summary),
          )
        : { result: content.result, resultCut: content.resultCut },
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
      this.#settle(task, true);
      task.stop?.finish(false);
      this.#tasks.delete(id);
      return true;
    }
    return false;
  }

  #snapshot(task: Task) {
    const ended = task.content.status !== "running";
    const { awaited: _awaited, ...content } = task.content;
    task.content = {
      ...content,
      ...(!ended && task.foreground && !task.background && { awaited: true }),
      ...(content.task && { task: this.#safe(task, content.task) }),
      ...task.steps.snapshot(ended, (label) => this.#safe(task, label)),
    };
  }

  #change(task: Task): void {
    this.#snapshot(task);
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
        error: task.failureText ?? failedTask,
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

  #settle(task: Task, interrupted: boolean): void {
    const end = task.toolEnd;
    if (!task.background && !task.notified && end && !task.content.result) {
      if (end.failed) task.failureText ??= this.#failure(end.result, task.id);
      this.#end(task, end.failed ? "failed" : "done", {
        result: this.#safe(task, end.result ?? ""),
        resultCut: end.resultCut,
      });
    } else if (interrupted || !task.background) this.#end(task, "stopped");
    task.toolEnd = undefined;
  }

  endTurn(interrupted: boolean): void {
    for (const pending of this.#calls.values()) pending.show();
    for (const task of this.#tasks.values()) {
      this.#settle(task, interrupted);
      task.inTurn = false;
    }
    if (this.#omitted) this.#report(omittedSubagents(this.#omitted));
    this.#calls.clear();
    this.#early.clear();
    this.#models.clear();
    for (const [tool, task] of this.#pairs) {
      if (this.#tasks.get(task.id) !== task || (!task.background && task.notified))
        this.#pairs.delete(tool);
    }
    this.#created = 0;
    this.#omitted = 0;
  }

  close(): void {
    this.endTurn(true);
    for (const task of this.#tasks.values()) task.stop?.finish(false);
    this.#tasks.clear();
    this.#pairs.clear();
  }
}
