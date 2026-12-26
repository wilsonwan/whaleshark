import type { Handlers } from "../methods.ts";
import type { Terminals } from "./terminals.ts";

export type TerminalHandlers = Pick<
  Handlers,
  | "terminals.list"
  | "terminals.create"
  | "terminals.attach"
  | "terminals.detach"
  | "terminals.input"
  | "terminals.read"
  | "terminals.resize"
  | "terminals.close"
>;

export function createTerminalHandlers(terminals: Terminals): TerminalHandlers {
  return {
    "terminals.list": async (params, call) => {
      await terminals.settled();
      if (params.watch)
        call.subscribe(
          "terminals",
          terminals.watch((name, data) => call.sendEvent(name, data)),
        );
      return { terminals: terminals.list(params.target) };
    },
    "terminals.create": async ({ target, cols, rows, job, command }) => ({
      terminal: await terminals.create(target, { cols, rows }, "user", undefined, job, command),
    }),
    "terminals.attach": (params, call) => terminals.attach(params.terminal, params.transfer, call),
    "terminals.detach": (params, call) => {
      terminals.detach(call.transfers, params.transfer);
      return {};
    },
    "terminals.input": async (params) => {
      await terminals.input(params.terminal, params.data, "user");
      return {};
    },
    "terminals.read": async ({ target, terminal }) => {
      await terminals.settled();
      return terminals.text(target, terminal);
    },
    "terminals.resize": async ({ terminal, cols, rows }) => ({
      terminal: await terminals.resize(terminal, { cols, rows }),
    }),
    "terminals.close": async (params) => {
      await terminals.close(params.terminal);
      return {};
    },
  };
}
