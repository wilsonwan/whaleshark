import type { SessionPort, Terminal } from "@whaleshark/protocol";
import type { Outcome } from "../sessions";
import type { TerminalPort } from "../terminals";
import { endCommandPage, stateOfStart, type PageStart } from "./command-pages";
import { portOf } from "./forward-address";

const oftenFor = 60_000;

/**
 * Looks for the port of a started command until it is there or the command ended, and drops the start
 * when its terminal is closed. Returns how to stop.
 */
export function followCommand(
  session: string,
  start: PageStart,
  {
    terminals,
    listPorts,
    known,
    looked,
    found,
    ended,
  }: {
    terminals: TerminalPort;
    listPorts: () => Promise<Outcome<readonly SessionPort[]>>;
    /** Called once it is known whether the terminal is still there. */
    known: () => void;
    looked: (ports: readonly SessionPort[]) => void;
    found: () => void;
    ended: (terminal: Terminal) => void;
  },
) {
  let on = true;
  let terminal = start.terminal;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let wake = () => {};
  const waits = () => on && stateOfStart(session, start)?.kind === "waiting";

  function update(record: Terminal) {
    if (terminal.state !== "running" || record.state === "running") return;
    terminal = record;
    wake();
  }

  async function check() {
    const reply = await terminals.list();
    if (!on) return;
    const record = reply.ok && reply.value.terminals.find(({ id }) => id === terminal.id);
    if (record) update(record);
    else if (reply.ok) endCommandPage(session, start);
    known();
  }

  async function look(checked: Promise<void>) {
    while (waits()) {
      const hadEnded = terminal.state !== "running";
      const [reply] = await Promise.all([listPorts(), checked]);
      if (!waits()) return;
      const ports = reply.ok ? reply.value : [];
      if (ports.some(({ port }) => port === portOf(start.address))) return found();
      if (hadEnded) return ended(terminal);
      if (terminal.state !== "running") continue;
      looked(ports);
      await new Promise<void>((resolve) => {
        wake = resolve;
        timer = setTimeout(resolve, Date.now() - start.since < oftenFor ? 1000 : 5000);
      });
      clearTimeout(timer);
    }
  }

  const stopWatching = terminals.watch((change) => {
    if (change === null) void check();
    else if (change === terminal.id) endCommandPage(session, start);
    else if (typeof change === "object" && change.id === terminal.id) update(change);
  });
  void look(check());
  return () => {
    on = false;
    clearTimeout(timer);
    stopWatching();
  };
}
