import type { RequestDetails } from "@whaleshark/protocol";
import type { AdapterEvent, UsageEvent } from "../adapter.ts";
import { known, toolOutcomes, type Attributes, type Outcome, type StepName } from "./attributes.ts";
import { commandKind } from "./commands.ts";
import { genAi, genAiOperations } from "./genai.ts";
import { record, type Span } from "./index.ts";

interface TurnOptions {
  session: string;
  project: string;
  parentSession: string | null | undefined;
  agent: string;
  model: string | null;
  cause: NonNullable<Attributes["whaleshark.turn.cause"]>;
}

type ItemEvent = Extract<AdapterEvent, { type: "item-added" | "item-changed" }>;

const answers: ReadonlySet<unknown> = new Set(["agent", "thinking", "tool", "subagent"]);

type ToolKind = NonNullable<Attributes[typeof genAi.tool]>;

/** Agents name them `mcp__server__tool` or `server.tool`. */
const namesOfMcpTools = /^mcp[_:]|__|\./;

interface ToolStart {
  kind: ToolKind;
  attributes: Attributes;
}

function fields(value: unknown): Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

/** What the tool of an item is, without its name, its input or its output. */
export function toolOf(content: Readonly<Record<string, unknown>>): ToolStart | undefined {
  if (content.kind === "subagent") return { kind: "subagent", attributes: {} };
  if (content.kind === "compaction") return { kind: "compact", attributes: {} };
  if (content.kind !== "tool") return undefined;
  const { kind, command, name } = fields(content.tool);
  if (kind === "command")
    return {
      kind: "shell",
      attributes: {
        "whaleshark.command.kind": typeof command === "string" ? commandKind(command) : "other",
      },
    };
  if (kind === "other")
    return {
      kind: typeof name === "string" && namesOfMcpTools.test(name) ? "mcp" : "other",
      attributes: {},
    };
  return {
    kind: known(genAi.tool, typeof kind === "string" ? kind : "other") ?? "other",
    attributes: {},
  };
}

function outcomeOf(content: Readonly<Record<string, unknown>>): Outcome | undefined {
  const { status } = content;
  if (status === "stopped") return "stopped";
  return typeof status === "string" && Object.hasOwn(toolOutcomes, status)
    ? toolOutcomes[status as keyof typeof toolOutcomes]
    : undefined;
}

const runningTurns = new Map<string, Span>();

/** The turn that runs in a session now. */
export const runningTurn = (session: string | null | undefined) =>
  session ? runningTurns.get(session) : undefined;

const tokenTotals = () => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 });

/** Follows one turn through the events that every agent's adapter reports. */
export class TurnRecord {
  readonly span: Span;
  readonly #session: string;
  readonly #period = record.period;
  #of: Attributes;
  #start = record.steady();
  #waits = new Map<string, Span>();
  #waitingSince: number | undefined;
  #waited = 0;
  #firstOutput: number | undefined;
  #tools = new Map<string, { span: Span; waited: number; kind: ToolKind }>();
  #toolCount = 0;
  #failedTools = 0;
  #tokens = tokenTotals();
  #hasTokens = false;
  #ended = false;

  constructor(options: TurnOptions, parent?: Span) {
    this.#session = options.session;
    this.#of = {
      [genAi.conversation]: options.session,
      [genAi.agent]: known(genAi.agent, options.agent),
    };
    this.span = record.start(
      genAiOperations.agent,
      {
        ...this.#of,
        [genAi.operation]: genAiOperations.agent,
        ...(options.model !== null && { [genAi.model]: options.model }),
        "whaleshark.project.id": options.project,
        "whaleshark.session.parent.id": options.parentSession ?? undefined,
        "whaleshark.turn.cause": options.cause,
      },
      { parent },
    );
    runningTurns.set(this.#session, this.span);
  }

  /** Measures one step on the way to the agent's answer. */
  step<T>(step: StepName, work: () => T): T {
    if (this.#period.aborted) return work();
    return record.run(this.span, () =>
      record.time("step", { ...this.#of, "whaleshark.step": step }, work),
    );
  }

  opensAgent(): void {
    this.span.set({ "whaleshark.turn.new_process": true });
  }

  /** Takes an event that the session took as well. */
  item(event: ItemEvent): void {
    if (this.#period.aborted) return;
    const content = fields(event.content);
    if (answers.has(content.kind)) this.#answers();
    const tool = toolOf(content);
    if (!tool || (event.type === "item-changed" && !this.#tools.has(event.key))) return;
    const outcome = outcomeOf(content);
    let running = this.#tools.get(event.key);
    if (!running) {
      this.#toolCount++;
      const span = record.start(
        genAiOperations.tool,
        {
          ...this.#of,
          ...tool.attributes,
          [genAi.operation]: genAiOperations.tool,
          [genAi.tool]: tool.kind,
        },
        { parent: this.span },
      );
      running = { span, waited: this.#waitedSoFar(), kind: tool.kind };
      this.#tools.set(event.key, running);
    }
    if (!outcome) return;
    this.#tools.delete(event.key);
    if (outcome === "failed") this.#failedTools++;
    const { exitCode } = fields(content.tool);
    running.span.end({
      "whaleshark.outcome": outcome,
      "process.exit.code": typeof exitCode === "number" ? exitCode : undefined,
      ...this.#waitedIn(running.waited),
      ...(outcome === "failed" && { "error.type": "tool_failed" }),
    });
  }

  asks(request: string, kind: RequestDetails["kind"]): void {
    if (this.#period.aborted) return;
    if (this.#waits.size === 0) this.#waitingSince = record.steady();
    this.#waits.set(
      request,
      record.start(
        "wait_for_person",
        { ...this.#of, "whaleshark.wait.kind": kind, "whaleshark.request.id": request },
        { parent: this.span },
      ),
    );
  }

  answered(request: string, outcome: Outcome): void {
    const wait = this.#waits.get(request);
    if (!wait) return;
    wait.end({ "whaleshark.outcome": outcome });
    this.#waits.delete(request);
    if (this.#waits.size > 0 || this.#waitingSince === undefined) return;
    this.#waited += record.steady() - this.#waitingSince;
    this.#waitingSince = undefined;
  }

  /** What the agent said it used. Agents may say so after the turn ended. */
  used(event: UsageEvent): void {
    if (this.#period.aborted || event.totalsOnly) return;
    this.#hasTokens = true;
    const tokens = this.#tokens;
    tokens.input += event.input + event.cacheRead + event.cacheWrite;
    tokens.output += event.output;
    tokens.cacheRead += event.cacheRead;
    tokens.cacheWrite += event.cacheWrite;
    tokens.reasoning += event.reasoning ?? 0;
    if (event.model !== null) this.span.set({ [genAi.model]: event.model });
    if (this.#ended && !event.more)
      record.event("turn_usage", { ...this.#of, ...this.#usage() }, this.span);
  }

  end(outcome: Outcome, error?: Attributes["error.type"]): void {
    if (this.#ended) return;
    this.#ended = true;
    if (runningTurns.get(this.#session) === this.span) runningTurns.delete(this.#session);
    for (const request of this.#waits.keys()) this.answered(request, "cancelled");
    for (const { span, waited, kind } of this.#tools.values())
      span.end({
        ...(kind !== "subagent" && { "whaleshark.outcome": "cancelled" }),
        ...this.#waitedIn(waited),
      });
    this.#tools.clear();
    this.span.end({
      "whaleshark.outcome": outcome,
      "error.type": error,
      "whaleshark.turn.tools": this.#toolCount,
      "whaleshark.turn.tools_failed": this.#failedTools,
      "whaleshark.turn.first_output": this.#firstOutput,
      ...this.#waitedIn(0),
      ...this.#usage(),
    });
  }

  /** The agent showed the first sign of an answer. */
  #answers(): void {
    this.#firstOutput ??= Math.max(0, (record.steady() - this.#start - this.#waitedSoFar()) / 1000);
  }

  #waitedSoFar(): number {
    return (
      this.#waited + (this.#waitingSince === undefined ? 0 : record.steady() - this.#waitingSince)
    );
  }

  #waitedIn(before: number): Attributes {
    const waited = this.#waitedSoFar() - before;
    return waited > 0 ? { "whaleshark.waited": waited / 1000 } : {};
  }

  #usage(): Attributes {
    if (!this.#hasTokens) return {};
    const { input, output, cacheRead, cacheWrite, reasoning } = this.#tokens;
    return {
      [genAi.inputTokens]: input,
      [genAi.outputTokens]: output,
      [genAi.cacheReadTokens]: cacheRead,
      [genAi.cacheWriteTokens]: cacheWrite,
      [genAi.reasoningTokens]: reasoning,
    };
  }
}
