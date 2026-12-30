import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";
import type { SessionPort, Terminal } from "@whaleshark/protocol";
import { plainText } from "../git";
import { useSource, type Session } from "../sessions";
import { exitText, lostText, showTerminal, startTerminal, useTerminals } from "../terminals";
import { Button } from "../ui/Button";
import {
  changeCommandPage,
  endCommandPage,
  stateOfStart,
  useCommandPage,
  type Destination,
  type PageStart,
} from "./command-pages";
import type { Target } from "./desktop";
import { followCommand } from "./follow-command";
import { portOf } from "./forward-address";
import { useOpenAddress } from "./open-port";
import { useDiscovery } from "./ServerList";
import { serverList } from "./server-list";

const mostOtherPorts = 4;

const shown = (destination: Destination) =>
  typeof destination === "number" ? `localhost:${destination}` : destination.host;

function endedText({ command }: PageStart, terminal: Terminal) {
  const how = terminal.state === "lost" ? lostText : `It ${exitText(terminal)}.`;
  return `${plainText(command.name)} ended before its page answered. ${how}`;
}

/**
 * Opens the page of the command that was started last in the session, once its server answers. It
 * looks only while the caller is on the screen. Undefined while there is no such command.
 */
export function useFollowedCommand(
  session: Session,
  { machine, session: rawSession }: Target,
  connection: number | null,
  /** Called before a button that has the focus goes away. */
  takeFocus: () => void,
) {
  const page = useCommandPage(session.id);
  const start = page?.start;
  const browse = useOpenAddress(session);
  const { enabled } = useDiscovery();
  const canOpen = !!browse && enabled;
  const source = useSource();
  const terminals = useTerminals();
  const area = useRef<HTMLDivElement>(null);
  const opening = useRef<AbortController>(null);
  const [seen, setSeen] = useState<{ start: PageStart; ports?: readonly SessionPort[] }>();

  function leaveArea() {
    if (area.current?.contains(document.activeElement)) takeFocus();
  }
  async function open(start: PageStart, destination: Destination) {
    opening.current?.abort();
    const { signal } = (opening.current = new AbortController());
    leaveArea();
    const opened = await browse?.(destination, signal);
    if (!opened && !signal.aborted)
      changeCommandPage(session.id, start, { kind: "failed", destination });
  }
  const follow = useEffectEvent((start: PageStart, connection: number) =>
    followCommand(session.id, start, {
      terminals: terminals.source(machine, connection, rawSession),
      listPorts: () => serverList(source, session.id, connection).look(),
      known: () => setSeen((before) => before ?? { start }),
      looked: (ports) => setSeen({ start, ports }),
      found: () => void open(start, start.address),
      ended(terminal) {
        leaveArea();
        changeCommandPage(session.id, start, { kind: "ended", terminal });
      },
    }),
  );
  useEffect(() => {
    if (!start || !canOpen || connection === null) return;
    const stop = follow(start, connection);
    return () => {
      stop();
      opening.current?.abort();
      if (stateOfStart(session.id, start)?.kind === "opening")
        changeCommandPage(session.id, start, { kind: "waiting" });
      setSeen(undefined);
    };
  }, [start, canOpen, connection, session.id]);

  if (!page || !browse || !enabled) return undefined;
  const { state } = page;
  if (seen?.start !== page.start || (state.kind === "waiting" && !seen.ports))
    return { words: "", failed: false, buttons: null };

  const { command, address, terminal } = page.start;
  const press = (destination: Destination) => {
    changeCommandPage(session.id, page.start, { kind: "opening", destination });
    void open(page.start, destination);
  };
  const say = (words: string, buttons: ReactNode, failed = false) => ({
    words,
    failed,
    buttons: (
      <div ref={area} className="flex flex-wrap gap-1.5 py-1">
        {buttons}
      </div>
    ),
  });
  const stopWaiting = (
    <Button
      size="small"
      variant="quiet"
      onClick={() => {
        leaveArea();
        endCommandPage(session.id);
      }}
    >
      Stop waiting
    </Button>
  );
  switch (state.kind) {
    case "waiting": {
      const others = (seen.ports ?? []).filter(({ port }) => port !== portOf(address));
      return say(
        `Waiting for ${shown(address)}. ${plainText(command.name)} is starting.`,
        <>
          <Button size="small" onClick={() => press(address)}>
            Open anyway
          </Button>
          {others.slice(0, mostOtherPorts).map(({ port, program }) => (
            <Button key={port} size="small" onClick={() => press(port)}>
              {`Port ${port}${program ? " · " + plainText(program) : ""}`}
            </Button>
          ))}
          {stopWaiting}
        </>,
      );
    }
    case "opening":
      return say(`Opening ${shown(state.destination)}…`, stopWaiting);
    case "failed":
      return say(
        `Could not open ${shown(state.destination)}.`,
        <Button size="small" onClick={() => press(state.destination)}>
          Try again
        </Button>,
        true,
      );
    case "ended":
      return say(
        endedText(page.start, state.terminal),
        <>
          <Button size="small" onClick={() => startTerminal(command)}>
            Run again
          </Button>
          <Button size="small" variant="quiet" onClick={() => showTerminal(terminal.id)}>
            Show terminal
          </Button>
        </>,
        true,
      );
  }
}
