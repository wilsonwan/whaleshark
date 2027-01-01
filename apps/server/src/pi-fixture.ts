import { plainText } from "./clean-text.ts";
import { PassThrough } from "node:stream";
import type { AdapterEvent, AdapterOpenOptions, UsageSoFar } from "./adapter.ts";
import { PiConversation } from "./pi-conversation.ts";
import { TestClock } from "./test-sessions.ts";
import type { Fields } from "./pi-rpc.ts";

export function fixture(
  reference?: string,
  includeCommands = false,
  choice?: Partial<
    Pick<AdapterOpenOptions, "model" | "thinkingLevel" | "imported" | "onModelFallback" | "fast">
  > & { speed?: (fast: boolean) => Promise<boolean> },
  usageSoFar?: UsageSoFar,
  copyOf?: AdapterOpenOptions["copyOf"],
) {
  const events: AdapterEvent[] = [];
  const commands: Fields[] = [];
  const drops: string[] = [];
  const logs: string[] = [];
  const raw: string[] = [];
  const input = new PassThrough();
  input.on("data", (data: Buffer) => {
    const command = JSON.parse(data.toString()) as Fields;
    if (
      (command.type === "get_commands" && !includeCommands) ||
      (command.type === "get_fork_messages" && !copyOf)
    )
      send({
        type: "response",
        id: command.id,
        command: command.type,
        success: false,
        error: "Unavailable",
      });
    else commands.push(command);
  });
  const clock = new TestClock();
  let closes = 0;
  const pi = new PiConversation(
    {
      clean: plainText,
      reference,
      usageSoFar,
      copyOf,
      ...choice,
      report: (event) => events.push(event),
      log: (line) => logs.push(line),
      rawLog: (line) => raw.push(line),
      drop: (reason) => drops.push(reason),
    },
    input,
    clock,
    () => {
      closes++;
      pi.close();
    },
    choice?.onModelFallback &&
      (async () => {
        throw new Error("Unexpected default lookup");
      }),
  );
  const send = (record: Fields) => pi.line(JSON.stringify(record));
  const reply = (index: number, data?: Fields, extra: Fields = {}) => {
    const command = commands[index]!;
    send({
      type: "response",
      id: command.id,
      command: command.type,
      success: true,
      data:
        data ??
        (command.type === "get_state"
          ? { sessionId: reference ?? "ref" }
          : command.type === "clear_queue"
            ? { steering: [], followUp: [] }
            : undefined),
      ...extra,
    });
  };
  const running = (id = "ref") => {
    pi.start("text");
    reply(0);
    reply(1, { disposition: "started" });
    reply(2, { sessionId: id });
  };
  const settle = (aborted = false) => send({ type: "agent_settled", aborted });
  return {
    pi,
    events,
    input,
    logs,
    raw,
    drops,
    commands,
    send,
    reply,
    running,
    settle,
    clock,
    closed: () => closes,
  };
}
