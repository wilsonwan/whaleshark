import type { AttributeName } from "./attributes.ts";
import { genAi, genAiOperations } from "./genai.ts";

/** The numbers OTLP gives the kinds of a span. */
const kind = { internal: 1, server: 2, client: 3 } as const;

export interface Operation {
  kind: 1 | 2 | 3;
  /** The attribute whose value follows the operation in the name of its span. */
  named?: AttributeName;
  /**
   * One that is quicker and did not fail is only counted, or left out when the summaries do not
   * count its operation. Zero keeps every one.
   */
  slowMs: number;
  /** Known to the next start of the server when this one ends without ending it. */
  tracked?: true;
  /** Its beginning is written at once. */
  announced?: true;
  /** What the summaries of quick work count it by. */
  counted?: AttributeName;
}

/** Everything with a length that the record knows. */
export const operations = {
  server_run: { kind: kind.internal, slowMs: 0, tracked: true, announced: true },
  server_start: { kind: kind.internal, slowMs: 0 },
  start_session: { kind: kind.internal, slowMs: 0 },
  step: { kind: kind.internal, named: "whaleshark.step", slowMs: 5 },
  [genAiOperations.agent]: {
    kind: kind.internal,
    named: genAi.agent,
    slowMs: 0,
    tracked: true,
    announced: true,
  },
  [genAiOperations.tool]: { kind: kind.internal, named: genAi.tool, slowMs: 0, tracked: true },
  wait_for_person: {
    kind: kind.internal,
    named: "whaleshark.wait.kind",
    slowMs: 0,
    tracked: true,
    announced: true,
  },
  agent_process: {
    kind: kind.internal,
    named: genAi.agent,
    slowMs: 0,
    tracked: true,
    announced: true,
  },
  short_text: { kind: kind.internal, named: "whaleshark.short_text", slowMs: 0 },
  call: {
    kind: kind.server,
    named: "whaleshark.method",
    slowMs: 200,
    counted: "whaleshark.method",
  },
  database: {
    kind: kind.client,
    named: "db.operation.name",
    slowMs: 50,
    counted: "db.operation.name",
  },
  git: {
    kind: kind.internal,
    named: "whaleshark.git.command",
    slowMs: 500,
    counted: "whaleshark.git.command",
  },
  mcp: { kind: kind.client, named: genAi.mcpMethod, slowMs: 1000, counted: genAi.mcpMethod },
  /** What an app measured and handed over: from the act of the person until the app showed it. */
  app_open_session: { kind: kind.client, slowMs: 0 },
  app_send: { kind: kind.client, slowMs: 0 },
  app_connect: { kind: kind.client, slowMs: 0 },
  app_step: { kind: kind.client, named: "whaleshark.app.step", slowMs: 0 },
  event_loop_stall: { kind: kind.internal, slowMs: 0 },
} as const satisfies Record<string, Operation>;

export type OperationName = keyof typeof operations;

/** Everything that happens at a moment. */
export const eventNames = [
  "server_run.started",
  "invoke_agent.started",
  "wait_for_person.started",
  "agent_process.started",
  /** What a turn used, told after the turn ended. */
  "turn_usage",
  "client.connected",
  "client.disconnected",
  /** What this computer and its hub do together began, ended or failed. */
  "hub.changed",
  /** Links of guests were made, opened, ended or refused. */
  "guests.changed",
  /** The clock went on while the server did not run: the computer slept, or its clock was set. */
  "clock_gap",
  "quick_work",
  /** Entries were left out because too many came at once or could not be written. */
  "entries_lost",
] as const;
export type EventName = (typeof eventNames)[number];
