import type { Writable } from "node:stream";
import type { AdapterOpenOptions, ReportedTurnEnd } from "./adapter.ts";
import type { ProcessExit } from "./agent-process.ts";
import { cutString } from "./item-size.ts";
import { quote } from "./log.ts";
import { validSessionId } from "./pi-program.ts";
import { fields, PiRpc, type Fields } from "./pi-rpc.ts";
import { piError, PiTurn } from "./pi-turn.ts";
import type { SessionClock } from "./timeline.ts";

type Output = Pick<AdapterOpenOptions, "report" | "drop" | "log" | "rawLog" | "reference">;
interface Active {
  turn: PiTurn;
  phase: "starting" | "prompt" | "running" | "stopping";
  stopped: boolean;
  observed: boolean;
  early?: boolean;
  checkId?: string;
}

const moved =
  "Pi keeps this conversation in another folder, so Whaleshark cannot continue it here.";
const unanswered = "Pi stopped answering. Send the message again.";
const dialogs = new Set(["confirm", "input", "editor", "select"]);

export class PiConversation {
  #output: Output;
  #rpc: PiRpc;
  #shutdown: () => void;
  #active?: Active;
  #number = 0;
  #ready = false;
  #asked = false;
  #openedId?: string;
  #reported = false;
  #settled = false;
  #closed = false;
  #late = 0;
  #diagnostic = "";

  constructor(output: Output, input: Writable, clock: SessionClock, shutdown: () => void) {
    this.#output = output;
    this.#shutdown = shutdown;
    this.#rpc = new PiRpc(input, clock, () => this.#fail(unanswered));
  }

  start(text: string) {
    if (this.#closed) throw new Error(unanswered);
    this.#logLate();
    const active: Active = {
      turn: new PiTurn(++this.#number, {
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
    const prompt = () => {
      if (this.#active !== active) return;
      active.phase = "prompt";
      this.#rpc.send("prompt", (record) => this.#prompt(active, record), text);
    };
    if (this.#ready) return prompt();
    this.#rpc.send("get_state", (record) => {
      if (!record.success) return this.#fail(piError(record.error));
      const id = fields(record.data) ? record.data.sessionId : undefined;
      if (this.#output.reference !== undefined && this.#output.reference !== id)
        return this.#fail(
          "Pi opened a different conversation. Whaleshark cannot continue it here.",
        );
      if (validSessionId(id)) this.#openedId = id;
      this.#ready = true;
      this.#diagnostic = "";
      prompt();
    });
  }

  #prompt(active: Active, record: Fields) {
    if (this.#active !== active) return;
    if (!record.success) return this.#end({ outcome: "failed", error: piError(record.error) });
    if (!this.#asked) {
      this.#asked = true;
      this.#rpc.send("get_state", (response) => {
        const id = fields(response.data) ? response.data.sessionId : undefined;
        if (response.success && validSessionId(id)) this.#reference(id);
        else this.#output.log("Pi did not give a usable session id");
      });
    }
    const disposition = fields(record.data) ? record.data.disposition : undefined;
    if (disposition === "handled") return this.#end({ outcome: "done" });
    if (disposition !== "started")
      return this.#end({ outcome: "failed", error: piError(record.error) });
    active.phase = "running";
    if (active.early !== undefined) return this.#settle(active, active.early);
    if (active.stopped) this.interrupt();
  }

  interrupt() {
    const active = this.#active;
    if (!active) return;
    active.stopped = true;
    if (active.phase === "starting") return this.#end({ outcome: "interrupted" });
    if (active.phase !== "running") return;
    active.phase = "stopping";
    this.#rpc.send("clear_queue", (response) => {
      if (this.#active !== active) return;
      if (!response.success)
        return this.#fail(piError(response.error, "Pi could not clear the queue."));
      this.#rpc.send("abort", () => {});
    });
  }

  #reference(id: string) {
    this.#reported = true;
    this.#output.report({ type: "reference", reference: id });
  }

  #saveReference() {
    if (this.#asked && !this.#reported && this.#openedId) this.#reference(this.#openedId);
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
        if (!state.isStreaming && !state.isCompacting) this.#end(active.turn.end(aborted));
        else {
          active.observed = true;
          this.#stale();
        }
      });
      return;
    }
    this.#settled = true;
    this.#end(active.turn.end(aborted));
  }

  #end(result: ReportedTurnEnd) {
    if (!this.#active) return;
    this.#active = undefined;
    this.#rpc.finishTurn();
    this.#saveReference();
    if (this.#asked && !this.#reported && result.outcome === "done") {
      this.#output.report({
        type: "turn-ended",
        outcome: "failed",
        error: "Pi did not give a session id. Whaleshark cannot resume this conversation.",
      });
      this.#shutdown();
      return;
    }
    this.#output.report({ type: "turn-ended", ...result });
  }

  #fail(error: string) {
    this.#end({ outcome: "failed", error });
    this.#shutdown();
  }

  stderr(line: string) {
    if (this.#closed || this.#ready) return;
    if (this.#output.reference && line.startsWith("Session found in different project: "))
      return this.#fail(moved);
    if (
      this.#output.reference &&
      line === `No session found matching '${this.#output.reference}'`
    ) {
      this.#active = undefined;
      this.#output.report({ type: "conversation-gone" });
      this.#shutdown();
      return;
    }
    this.#diagnostic = cutString(`${this.#diagnostic} ${line}`.trim(), 2000);
  }

  line(line: string) {
    if (this.#closed) return;
    this.#output.rawLog(line);
    if (
      !this.#ready &&
      this.#output.reference &&
      line.startsWith("Session found in different project: ")
    )
      return this.#fail(moved);
    let record: unknown;
    try {
      record = JSON.parse(line);
      if (fields(record) && this.#handle(record)) return;
    } catch {
      this.#output.drop("an unreadable Pi record");
      return;
    }
    if (fields(record)) this.#dropped(record);
    const type =
      fields(record) && typeof record.type === "string" ? quote(record.type) : "without a type";
    const tool =
      fields(record) && typeof record.toolName === "string" ? ` for ${quote(record.toolName)}` : "";
    this.#output.drop(`a Pi record ${type}${tool}`);
  }

  #dropped(record: Fields) {
    this.#output.rawLog(
      JSON.stringify({
        piDropped: typeof record.type === "string" ? cutString(record.type, 100) : "unknown",
        toolName: typeof record.toolName === "string" ? cutString(record.toolName, 100) : undefined,
      }),
    );
  }

  #handle(record: Fields): boolean {
    if (record.type === "response") return this.#rpc.receive(record);
    const active = this.#active;
    const dialog =
      record.type === "extension_ui_request" &&
      typeof record.method === "string" &&
      dialogs.has(record.method);
    if (dialog) {
      if (typeof record.id !== "string" || !record.id || record.id.length > 1024) {
        this.#fail("Whaleshark could not cancel a Pi extension question.");
        return false;
      }
      this.#rpc.cancel(record.id);
      if (this.#closed) return false;
      this.#output.log("Cancelled a Pi extension question");
      return (
        active?.turn.notice("A Pi extension asked something Whaleshark cannot show yet.") ?? true
      );
    }
    if (!active) {
      if (!this.#number) return false;
      this.#late++;
      this.#dropped(record);
      return true;
    }
    if (record.type === "extension_ui_request" && record.method === "notify") {
      return typeof record.message === "string" && active.turn.notice(record.message);
    }
    if (active.phase === "starting") return false;
    if (record.type === "agent_start" || record.type === "turn_start") {
      this.#observe(active);
      return false;
    }
    if (record.type === "agent_settled") {
      if (typeof record.aborted !== "boolean") return false;
      if (active.phase === "prompt") {
        if (active.early !== undefined) return false;
        active.early = record.aborted;
      } else this.#settle(active, record.aborted);
      return true;
    }
    if (active.phase === "prompt" && !active.observed) return false;
    const handled = active.turn.event(record);
    if (handled && record.type !== "extension_error") this.#observe(active);
    return handled;
  }

  #logLate() {
    if (this.#late)
      this.#output.log(`Dropped ${this.#late} Pi records after turn ${this.#number} ended`);
    this.#late = 0;
  }

  exited(exit: ProcessExit) {
    this.#saveReference();
    if (!this.#ready && this.#diagnostic)
      this.#end({ outcome: "failed", error: piError(this.#diagnostic) });
    this.close();
    this.#output.report({ type: "exited", ...exit });
  }

  close() {
    this.#closed = true;
    this.#active = undefined;
    this.#logLate();
    this.#rpc.close();
  }
}
