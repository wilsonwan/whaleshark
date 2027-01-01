import { stripVTControlCharacters } from "node:util";
import { piExtension, type SetSpeed } from "./pi-grant.ts";
import type { PiOutput } from "./pi-output.ts";
import type { Writable } from "node:stream";
import type {
  AdapterAttachment,
  AdapterOpenOptions,
  ModelSwitch,
  ReportedTurnEnd,
  RestartContext,
} from "./adapter.ts";
import { PiDialogs } from "./pi-dialogs.ts";
import { thinkingLevelIdSchema, type Answer } from "@whaleshark/protocol";
import { piCommands } from "./pi-commands.ts";
import { piInput } from "./pi-input.ts";
import { PiSelection, selection, type Selection } from "./pi-models.ts";
import { PiUsage } from "./pi-usage.ts";
import { PiSteering } from "./pi-steering.ts";
import type { ProcessExit } from "./agent-process.ts";
import { maxCleanedLength } from "./clean-text.ts";
import { validSessionId } from "./pi-program.ts";
import { dialog, fields, PiRpc, type Fields } from "./pi-rpc.ts";
import { count, piError, PiTurn } from "./pi-turn.ts";
import type { SessionClock } from "./timeline.ts";

type Output = Pick<
  AdapterOpenOptions,
  | "clean"
  | "report"
  | "drop"
  | "log"
  | "rawLog"
  | "reference"
  | "copyOf"
  | "usageSoFar"
  | "imported"
  | "onModelFallback"
> &
  Partial<Pick<AdapterOpenOptions, "model" | "thinkingLevel" | "fast">> & { speed?: SetSpeed };
interface Active {
  turn: PiTurn;
  manual: boolean;
  steering: PiSteering;
  prompt?: () => void;
  onStarted?: () => void;
  stats?: string;
  workModel?: string | null;
  ending?: ReportedTurnEnd;
  phase: "starting" | "prompt" | "running" | "stopping";
  stopped: boolean;
  observed: boolean;
  early?: boolean;
  checkId?: string;
  pointAsked?: true;
}

const moved =
  "Pi keeps this conversation in another folder, so Whaleshark cannot continue it here.";
const unanswered = "Pi stopped answering. Send the message again.";
const ambiguous = "Pi could not confirm whether it took the steered message.";

const toolsUnavailable = "Pi could not load Whaleshark's tools for this session.";

export class PiConversation {
  #privacy?: PiOutput;
  #handover?: Promise<void>;
  #release?: () => void;
  #toolsNotice: "pending" | "shown" | undefined;
  #output: Output;
  #rpc: PiRpc;
  #dialogs: PiDialogs;
  #status = new Map<string, string>();
  #clock: SessionClock;
  #shutdown: () => void;
  #active?: Active;
  #number = 0;
  #ready = false;
  #needsReference = false;
  #openedId?: string;
  #reported = false;
  #settled = false;
  #closed = false;
  #late = 0;
  #diagnostic = "";
  #selection: PiSelection;
  #usage: PiUsage;
  #defaults?: (model: string | null) => Promise<Selection>;
  #source?: string;
  #opened!: (ready: boolean) => void;
  #opening = new Promise<boolean>((resolve) => {
    this.#opened = resolve;
  });
  #commands?: string;
  #commandsUnavailable = false;
  #extensions = new Set<string>();
  #commandId?: string;
  #startupCommands?: string;

  constructor(
    output: Output,
    input: Writable,
    clock: SessionClock,
    shutdown: () => void,
    defaults?: (model: string | null) => Promise<Selection>,
    tools?: { output: PiOutput; handover: Promise<boolean>; release?: () => void },
  ) {
    this.#output = output;
    this.#source = output.reference ?? output.copyOf?.reference;
    this.#usage = new PiUsage(output.reference ? output.usageSoFar : undefined);
    this.#shutdown = shutdown;
    this.#rpc = new PiRpc(input, clock, (inputEnded) =>
      this.#fail(unanswered, inputEnded || undefined),
    );
    this.#clock = clock;
    this.#dialogs = new PiDialogs(this.#rpc, clock, output);
    this.#selection = new PiSelection(
      this.#rpc,
      output.clean,
      (error) => this.#fail(error),
      output.speed,
    );
    this.#defaults = defaults;
    this.#privacy = tools?.output;
    this.#release = tools?.release;
    this.#handover = tools?.handover.then((accepted) => {
      if (!accepted) this.#toolsFailed();
    });
  }

  #toolsFailed() {
    if (!this.#toolsNotice) {
      this.#release?.();
      if (this.#closed) return;
      this.#output.log(toolsUnavailable);
      this.#toolsNotice = "pending";
    }
    if (this.#active && this.#toolsNotice === "pending") {
      this.#toolsNotice = "shown";
      this.#active.turn.notice(toolsUnavailable);
    }
  }

  async setModel(model: string | null, level: string | null, fast = false): Promise<ModelSwitch> {
    try {
      if ((!this.#ready && !(await this.#opening)) || this.#closed)
        return { outcome: "failed", text: unanswered };
      const pair =
        model !== null && level !== null
          ? { id: model, level, fast }
          : this.#defaults?.(model).then((pair) => ({ ...pair, fast }));
      if (!pair) return { outcome: "failed", text: unanswered };
      return await this.#selection.switch(pair);
    } catch {
      return { outcome: "failed", text: "Pi could not read its default model and thinking level." };
    } finally {
      const active = this.#active;
      if (active && !this.#selection.switching) {
        active.prompt?.();
        active.steering.flush();
      }
    }
  }

  steer(key: string, text: string, attachments: readonly AdapterAttachment[]) {
    this.#active?.steering.add({ key, text, attachments });
  }

  compact() {
    this.#start(undefined, []);
  }

  start(
    text: string,
    attachments: readonly AdapterAttachment[] = [],
    restartContext?: RestartContext,
  ) {
    this.#start(text, attachments, restartContext);
  }

  whenTurnStarts(started: () => void) {
    const active = this.#active;
    if (!active) return;
    if (active.phase === "running") started();
    else active.onStarted = started;
  }

  #start(
    text: string | undefined,
    attachments: readonly AdapterAttachment[],
    restartContext?: RestartContext,
  ) {
    if (this.#closed) throw new Error(unanswered);
    this.#logLate();
    const active: Active = {
      manual: text === undefined,
      steering: new PiSteering(
        this.#rpc,
        this.#output,
        () => (this.#selection.switching ? undefined : !!this.#selection.current?.images),
        (name, command) => {
          if (this.#extensions.has(name)) return true;
          if (!command) return false;
          if (this.#commandsUnavailable) return true;
          return this.#commands === undefined ? undefined : false;
        },
        () => this.#finish(active),
      ),
      turn: new PiTurn(++this.#number, {
        clean: this.#output.clean,
        report: this.#output.report,
        log: this.#output.log,
        drop: (reason, type, toolName) => {
          this.#dropped({ type, toolName });
          this.#output.drop(reason);
        },
      }),
      phase: "starting",
      stopped: false,
      observed: false,
    };
    this.#active = active;
    if (this.#toolsNotice === "pending") this.#toolsFailed();
    const prompt = () => {
      if (this.#active !== active) return;
      if (this.#selection.switching) {
        active.prompt = prompt;
        return;
      }
      active.prompt = undefined;
      if (text === undefined) {
        active.phase = "running";
        this.#rpc.send("compact", (record) => {
          const end = active.stopped
            ? ({ outcome: "interrupted" } as const)
            : active.turn.compactEnd(
                "manual",
                record.success ? record.data : undefined,
                false,
                record.error,
              );
          this.#complete(active, end);
        });
        return;
      }
      active.phase = "prompt";
      try {
        const images = !!this.#selection.current?.images;
        this.#rpc.send(
          "prompt",
          (record) => this.#prompt(active, record),
          (id) => piInput(id, "prompt", text, attachments, images, restartContext),
        );
      } catch (error) {
        this.#end({
          outcome: "failed",
          error: piError(error instanceof Error ? error.message : undefined, this.#output.clean),
        });
      }
    };
    if (this.#ready) return prompt();
    const upTo = this.#output.reference === undefined ? this.#output.copyOf?.upTo : undefined;
    if (upTo && "before" in upTo)
      return this.#cutCopy(upTo.before, () => this.#open(active, prompt));
    this.#open(active, prompt);
  }

  #open(active: Active, prompt: () => void) {
    this.#rpc.send("get_state", (record) => {
      if (!record.success) return this.#fail(piError(record.error, this.#output.clean));
      const id = fields(record.data) ? record.data.sessionId : undefined;
      const { reference, copyOf } = this.#output;
      if (reference === undefined ? copyOf?.reference === id : reference !== id)
        return this.#fail(
          "Pi opened a different conversation. Whaleshark cannot continue it here.",
        );
      if (validSessionId(id)) this.#openedId = id;
      this.#selection.current = selection(record.data, this.#output.clean, this.#output.drop);
      const activate = () => {
        if (this.#closed || this.#active !== active) return;
        this.#ready = true;
        this.#opened(true);
        this.#diagnostic = "";
        this.#readCommands(true);
        prompt();
      };
      const handOver = () => {
        if (this.#handover) void this.#handover.then(activate);
        else activate();
      };
      const afterSpeed = () => {
        if (reference !== undefined ? !this.#output.imported || this.#output.usageSoFar : !copyOf)
          return handOver();
        this.#rpc.send("get_session_stats", (stats) => {
          if (
            this.#usage.inherit(stats.success ? stats.data : undefined) ||
            reference !== undefined
          )
            return handOver();
          this.#fail("Pi did not say what this conversation had used.");
        });
      };
      const ready = () => {
        if (!this.#output.fast) return afterSpeed();
        void this.#selection.speed(true).then((reason) => {
          if (this.#closed || this.#active !== active) return;
          if (reason) {
            this.#output.report({ type: "pi-fast-refused" });
            return this.#fail(reason);
          }
          afterSpeed();
        });
      };
      const { model, thinkingLevel } = this.#output;
      const current = this.#selection.current;
      if (
        model != null &&
        (current?.id !== model || (thinkingLevel != null && thinkingLevel !== current.level)) &&
        !this.#source
      )
        return this.#fail("Pi could not use the requested model and thinking level.");
      if (
        this.#output.onModelFallback &&
        model != null &&
        current?.id === model &&
        thinkingLevel == null
      )
        return ready();
      if (this.#source && this.#defaults) {
        const desired =
          model != null && thinkingLevel != null
            ? Promise.resolve({ id: model, level: thinkingLevel })
            : this.#defaults(model ?? null);
        const failed = (text: string) => {
          if (this.#closed || this.#active !== active || active.stopped) return;
          if (!this.#output.onModelFallback) return this.#fail(text);
          this.#output.onModelFallback();
          afterSpeed();
        };
        void desired.then(
          async (pair) => {
            if (current?.id !== pair.id || current.level !== pair.level) {
              const result = await this.#selection.switch(pair);
              if (result.outcome !== "switched") return failed(result.text);
            }
            ready();
          },
          () => failed("Pi could not restore the requested model and thinking level."),
        );
      } else ready();
    });
  }

  /** Pi copies a whole conversation only, so its copy is copied once more, up to the entry. */
  #cutCopy(entryId: string, onCut: () => void) {
    this.#rpc.send(
      "fork",
      (record) => {
        if (record.success && fields(record.data) && record.data.cancelled === false)
          return onCut();
        this.#fail(
          piError(record.error, this.#output.clean, "Pi could not go back to that message."),
        );
      },
      { entryId },
    );
  }

  /** Pi has stored the turn's own message by the time it starts to answer. */
  #askPoint(active: Active) {
    if (active.pointAsked || active.manual) return;
    active.pointAsked = true;
    this.#rpc.sendIfWritable("get_fork_messages", (record) => {
      const messages = record.success && fields(record.data) ? record.data.messages : undefined;
      const last: unknown = Array.isArray(messages) ? messages.at(-1) : undefined;
      if (this.#active !== active || !fields(last) || typeof last.entryId !== "string") return;
      this.#output.report({ type: "point", point: { before: last.entryId } });
    });
  }

  #prompt(active: Active, record: Fields) {
    if (this.#active !== active) return;
    if (!record.success)
      return this.#end({ outcome: "failed", error: piError(record.error, this.#output.clean) });
    if (!this.#needsReference) {
      this.#needsReference = true;
      this.#rpc.sendIfWritable("get_state", (response) => {
        const id = fields(response.data) ? response.data.sessionId : undefined;
        if (response.success && validSessionId(id)) this.#reference(id);
        else this.#output.log("Pi did not give a usable session id");
      });
    }
    const disposition = fields(record.data) ? record.data.disposition : undefined;
    if (disposition === "handled") return this.#end({ outcome: "done" });
    if (disposition !== "started")
      return this.#end({ outcome: "failed", error: piError(record.error, this.#output.clean) });
    active.phase = "running";
    active.onStarted?.();
    if (!active.observed) active.workModel = this.#selection.current?.id;
    if (active.early !== undefined) return this.#settle(active, active.early);
    if (active.stopped) this.interrupt();
    else active.steering.start();
  }

  answer(key: string, answer: Answer) {
    this.#dialogs.answer(key, answer);
  }

  interrupt() {
    const active = this.#active;
    if (!active) return;
    active.stopped = true;
    this.#dialogs.clear(true);
    active.steering.stop();
    if (active.ending) return this.#finish(active);
    if (active.phase === "starting") {
      this.#end({ outcome: "interrupted" });
      this.#shutdown();
      return;
    }
    if (active.phase !== "running") return;
    active.phase = "stopping";
    this.#rpc.send("clear_queue", (response) => {
      if (this.#active !== active) return;
      if (!response.success)
        return this.#fail(
          piError(response.error, this.#output.clean, "Pi could not clear the queue."),
        );
      if (!active.steering.cleared(response.data)) {
        this.#end({ outcome: "interrupted" });
        this.#shutdown();
        return;
      }
      this.#rpc.send("abort", () => {});
    });
  }

  #reference(id: string) {
    if (this.#output.copyOf) this.#usage.saveBaseline(this.#output.report);
    else if (this.#output.reference !== id && this.#output.usageSoFar) {
      if (this.#output.reference) this.#usage = new PiUsage();
      this.#usage.saveBaseline(this.#output.report);
    }
    this.#reported = true;
    this.#output.report({ type: "reference", reference: id });
  }

  #saveReference() {
    if (this.#needsReference && !this.#reported && this.#openedId) this.#reference(this.#openedId);
  }

  #stale() {
    this.#dropped({ type: "agent_settled" });
    this.#output.drop("a Pi settlement before the current run");
  }

  #observe(active: Active) {
    if (active.observed) return;
    active.observed = true;
    if (active.checkId || active.early !== undefined) {
      if (active.checkId) this.#rpc.discard(active.checkId);
      active.checkId = undefined;
      active.early = undefined;
      this.#stale();
    }
  }

  #settle(active: Active, aborted: boolean) {
    if (this.#settled && !active.observed && !active.stopped) {
      if (active.checkId) return;
      active.checkId = this.#rpc.send("get_state", (response) => {
        active.checkId = undefined;
        const state = response.data;
        if (!response.success || !fields(state) || typeof state.isStreaming !== "boolean")
          return this.#fail("Pi could not confirm whether the turn ended.");
        if (!state.isStreaming && !state.isCompacting)
          this.#complete(active, active.turn.end(aborted));
        else {
          active.observed = true;
          this.#stale();
        }
      });
      return;
    }
    this.#settled = true;
    this.#complete(active, active.turn.end(aborted));
  }

  #complete(active: Active, result: ReportedTurnEnd) {
    active.ending = result;
    this.#dialogs.clear(true);
    if (!active.manual) this.#readCommands();
    this.#finish(active);
  }

  #finish(active: Active) {
    if (this.#active !== active || !active.ending) return;
    const delivery = active.steering.stop();
    if (active.stopped) {
      this.#end({ outcome: "interrupted" });
      if (delivery !== "empty") this.#shutdown();
      return;
    }
    if (delivery === "pending") return;
    if (delivery === "unconfirmed") return this.#fail(ambiguous);
    if (!active.stats) this.#end(active.ending);
  }

  #workStarted(active: Active) {
    active.workModel = this.#selection.current?.id ?? null;
    this.#usage.started(active.workModel, this.#output.report);
  }

  #stats(active: Active) {
    if (active.stats) this.#rpc.discard(active.stats);
    this.#usage.requested(
      active.workModel === undefined ? (this.#selection.current?.id ?? null) : active.workModel,
    );
    active.workModel = undefined;
    active.stats = this.#rpc.sendIfWritable("get_session_stats", (record) => {
      active.stats = undefined;
      const data = record.success && fields(record.data) ? record.data : undefined;
      if (data) this.#usage.read(data, this.#output.drop);
      const usage = data?.contextUsage;
      if (fields(usage)) {
        const used = count(usage.tokens);
        const limit = count(usage.contextWindow);
        if (used !== null && limit) this.#output.report({ type: "context", used, limit });
      }
      this.#finish(active);
    });
  }

  #readCommands(startup = false) {
    if (this.#commandId) this.#rpc.discard(this.#commandId);
    const id = this.#rpc.sendIfWritable("get_commands", (record) => {
      if (startup) this.#startupCommands = undefined;
      else this.#commandId = undefined;
      const list =
        record.success && fields(record.data)
          ? piCommands(record.data.commands, this.#output.clean, this.#output.drop)
          : undefined;
      if (!list) {
        this.#commandsUnavailable = true;
        this.#active?.steering.flush();
        return;
      }
      if (this.#startupCommands) {
        this.#rpc.discard(this.#startupCommands);
        this.#startupCommands = undefined;
      }
      this.#commandsUnavailable = false;
      this.#extensions = list.extensions;
      const encoded = JSON.stringify(list.commands);
      if (encoded === this.#commands) return;
      this.#commands = encoded;
      this.#output.report({ type: "commands", commands: list.commands });
      this.#active?.steering.flush();
    });
    if (startup) this.#startupCommands = id;
    else this.#commandId = id;
  }

  #end(result: ReportedTurnEnd, untaken?: true) {
    if (!this.#active) return;
    if (this.#active.manual && result.outcome === "done" && this.#output.copyOf)
      this.#needsReference = true;
    const unfinished = result.outcome === "done" ? undefined : this.#active.workModel;
    this.#active.steering.stop();
    this.#active = undefined;
    this.#dialogs.clear(true);
    this.#rpc.finishTurn();
    this.#saveReference();
    this.#usage.finish(this.#output.report, unfinished);
    if (this.#needsReference && !this.#reported && result.outcome === "done") {
      this.#output.report({
        type: "turn-ended",
        outcome: "failed",
        error: "Pi did not give a session id. Whaleshark cannot resume this conversation.",
      });
      this.#shutdown();
      return;
    }
    this.#output.report({ type: "turn-ended", ...result, ...(untaken && { untaken }) });
  }

  #fail(error: string, untaken?: true) {
    this.#end({ outcome: "failed", error }, untaken);
    this.#shutdown();
  }

  stderr(line: string) {
    if (this.#closed || this.#ready) return;
    if (this.#source && line.startsWith("Session found in different project: "))
      return this.#fail(moved);
    if (this.#source && line === `No session found matching '${this.#source}'`) {
      this.#active = undefined;
      this.#output.report({ type: "conversation-gone" });
      this.#shutdown();
      return;
    }
    if (this.#diagnostic.length <= maxCleanedLength)
      this.#diagnostic = `${this.#diagnostic}\n${line}`.trim();
  }

  line(line: string) {
    if (this.#closed) return;

    if (!this.#ready && this.#source && line.startsWith("Session found in different project: "))
      return this.#fail(moved);
    const arrived = this.#clock.now();
    let record: unknown;
    try {
      record = JSON.parse(line);
      if (this.#privacy) {
        const safe = this.#privacy.record(record);
        record = safe.record;
        line = safe.line;
      }
      if (
        fields(record) &&
        (record.type === "compaction_end" ||
          (record.type === "response" && record.command === "compact"))
      ) {
        const result = record.type === "response" ? record.data : record.result;
        if (fields(result) && "summary" in result) {
          result.summary = typeof result.summary === "string" ? result.summary.length : null;
          line = JSON.stringify(record);
        }
      }
      if (fields(record) && record.type === "response" && record.command === "get_session_stats") {
        this.#output.rawLog(JSON.stringify({ type: record.type, command: record.command }));
        if (!this.#rpc.receive(record)) {
          this.#output.rawLog(JSON.stringify({ piDropped: record.type, command: record.command }));
          this.#output.drop("a Pi response for get_session_stats");
        }
        return;
      }
      if (
        fields(record) &&
        record.type === "response" &&
        (record.command === "get_fork_messages" || record.command === "fork")
      )
        line = JSON.stringify({
          type: record.type,
          command: record.command,
          success: record.success,
        });
      if (fields(record) && (dialog(record) || record.method === "setStatus"))
        line = JSON.stringify({ type: record.type, method: record.method });
      this.#output.rawLog(line);
      if (fields(record) && this.#handle(record, arrived)) return;
    } catch {
      if (record === undefined) this.#output.rawLog(this.#privacy?.scrub(line) ?? line);
      this.#output.drop("an unreadable Pi record");
      return;
    }
    if (fields(record)) this.#dropped(record);
    const type =
      fields(record) && typeof record.type === "string"
        ? this.#output.clean.quote(record.type)
        : "without a type";
    const tool =
      fields(record) && typeof record.toolName === "string"
        ? ` for ${this.#output.clean.quote(record.toolName)}`
        : "";
    this.#output.drop(`a Pi record ${type}${tool}`);
  }

  #dropped(record: Fields) {
    this.#output.rawLog(
      JSON.stringify({
        piDropped:
          typeof record.type === "string" ? this.#output.clean.cut(record.type, 100) : "unknown",
        toolName:
          typeof record.toolName === "string"
            ? this.#output.clean.cut(record.toolName, 100)
            : undefined,
      }),
    );
  }

  #handle(record: Fields, arrived: number): boolean {
    if (record.type === "response") return this.#rpc.receive(record);
    const active = this.#active;
    if (
      this.#privacy &&
      record.type === "extension_error" &&
      record.extensionPath === piExtension
    ) {
      this.#toolsFailed();
      return true;
    }
    if (record.type === "thinking_level_changed") {
      const level = thinkingLevelIdSchema.safeParse(record.level).data;
      if (!level) return false;
      if (this.#selection.current) this.#selection.current.level = level;
      return true;
    }
    if (record.type === "extension_ui_request" && record.method === "setStatus") {
      const { statusKey: key, statusText: text } = record;
      if (
        typeof key !== "string" ||
        !key ||
        key.length > 1024 ||
        (text !== undefined && typeof text !== "string")
      )
        return false;
      const visible = stripVTControlCharacters(text ?? "");
      if (!visible) {
        if (!this.#status.delete(key)) return true;
      } else {
        if (this.#status.size >= 8 && !this.#status.has(key)) return true;
        const line = this.#output.clean.line(visible, 160);
        if (this.#status.get(key) === line) return true;
        this.#status.set(key, line);
      }
      this.#output.report({ type: "pi-status", entries: [...this.#status.values()] });
      return true;
    }
    if (dialog(record)) {
      const allowed =
        !!active &&
        !active.stopped &&
        !active.ending &&
        active.early === undefined &&
        !active.checkId;
      const result = this.#dialogs.receive(record, allowed, arrived);
      if (result === "invalid") {
        this.#fail("Whaleshark could not cancel a Pi extension question.");
        return true;
      }
      if (result === "too-long" && !this.#closed)
        active?.turn.notice(
          "The Pi editor text was too long to show in full. The question was cancelled.",
        );
      if (result === "cancelled" && !this.#closed)
        active?.turn.notice("Whaleshark could not show a Pi extension question and cancelled it.");
      return true;
    }
    if (record.type === "agent_start" || record.type === "turn_start") {
      if (active && !active.ending && active.phase !== "starting") {
        this.#workStarted(active);
        this.#observe(active);
      }
      return true;
    }
    if (record.type === "agent_end") return true;
    if (!active || active.ending) {
      if (!this.#number) return false;
      this.#late++;
      this.#dropped(record);
      return true;
    }
    if (record.type === "extension_ui_request" && record.method === "notify") {
      return typeof record.message === "string" && active.turn.notice(record.message);
    }
    if (active.phase === "starting") return false;
    if (record.type === "agent_settled") {
      if (active.manual || typeof record.aborted !== "boolean") return false;
      if (active.phase === "prompt") {
        if (active.early !== undefined) return false;
        active.early = record.aborted;
      } else this.#settle(active, record.aborted);
      return true;
    }
    active.steering.observe(record);
    if (record.type === "queue_update") return true;
    if (active.phase === "prompt" && !active.observed) return false;
    if (
      record.type === "turn_end" ||
      record.type === "compaction_end" ||
      record.type === "compaction_start"
    ) {
      const trigger = active.manual ? "manual" : "auto";
      if (
        record.type !== "turn_end" &&
        record.reason !== undefined &&
        (active.manual
          ? record.reason !== "manual"
          : record.reason !== "overflow" && record.reason !== "threshold")
      )
        return false;
      if (record.type === "compaction_start") {
        this.#workStarted(active);
        active.turn.compactStart(trigger);
      } else {
        if (record.type === "compaction_end" && active.manual) {
          active.turn.manualEvent(record);
          this.#rpc.compactionEnded();
        } else if (record.type === "compaction_end")
          active.turn.compactEnd(
            trigger,
            record.result,
            record.aborted === true,
            record.errorMessage,
          );
        this.#stats(active);
      }
      this.#observe(active);
      return true;
    }
    if (
      record.type === "message_start" &&
      fields(record.message) &&
      record.message.role === "assistant"
    )
      this.#askPoint(active);
    active.turn.model = this.#selection.current?.name ?? null;
    const handled = active.turn.event(record);
    if (handled && record.type !== "extension_error") {
      if (
        active.workModel === undefined &&
        (record.type === "message_update" ||
          (fields(record.message) && record.message.role === "assistant"))
      )
        active.workModel = this.#selection.current?.id ?? null;
      this.#observe(active);
    }
    return handled;
  }

  #logLate() {
    if (this.#late)
      this.#output.log(`Dropped ${this.#late} Pi records after turn ${this.#number} ended`);
    this.#late = 0;
  }

  exited(exit: ProcessExit) {
    this.#dialogs.clear(false);
    this.#saveReference();
    if (this.#active?.ending && this.#active.stats) {
      this.#active.stats = undefined;
      this.#finish(this.#active);
    }
    if (!this.#ready && this.#diagnostic)
      this.#end({ outcome: "failed", error: piError(this.#diagnostic, this.#output.clean) });
    if (this.#active) this.#usage.finish(this.#output.report, this.#active.workModel);
    this.close("discard");
    this.#output.report({ type: "exited", ...exit });
  }

  close(mode: "drain" | "discard" = "drain") {
    this.#closed = true;
    if (this.#status.size) {
      this.#status.clear();
      this.#output.report({ type: "pi-status", entries: [] });
    }
    this.#dialogs.clear(true);
    this.#opened(false);
    this.#active = undefined;
    this.#logLate();
    this.#rpc.close(mode);
  }
}
