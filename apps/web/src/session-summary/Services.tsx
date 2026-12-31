import { ChevronDown, Server, Terminal } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useDiscovery, useOpenAddress } from "../browser";
import { serverList } from "../browser/server-list";
import { ready, useConnection, useShowBeside, useSource, type Session } from "../sessions";
import { useToolsPaneBeside } from "../shell";
import { startTerminal, useCanCreate, useFolderCommands } from "../terminals";
import { Menu, MenuItem } from "../ui/Menu";
import { Revealed } from "../ui/Revealed";
import { SectionHeading } from "../ui/SectionHeading";
import { LineButton } from "./Line";

const idle = () => () => {};
const empty = () => undefined;

export function useServices(session: Session, enabled: boolean, close: () => void) {
  const source = useSource();
  const discovery = useDiscovery();
  const online = ready(useConnection());
  const list =
    enabled &&
    session.archivedAt === null &&
    online &&
    discovery.enabled &&
    discovery.supported &&
    discovery.connection !== null
      ? serverList(source, session.id, discovery.connection)
      : undefined;
  const ports = useSyncExternalStore(list?.subscribe ?? idle, list?.snapshot ?? empty)?.ports;
  const commands = useFolderCommands(session);
  const canCreate = useCanCreate();
  const beside = useToolsPaneBeside();
  const showBeside = useShowBeside(session);
  return {
    commands: commands.length > 0 && online && (!beside || canCreate) && (
      <Menu
        align="end"
        wide
        trigger={
          <LineButton icon={<Terminal />} end={<ChevronDown className="size-3.5" />}>
            Folder commands
          </LineButton>
        }
      >
        {commands.map(({ id, command }) => (
          <MenuItem
            key={id}
            detail={command.line}
            onClick={() => {
              close();
              showBeside(() => startTerminal(command));
            }}
          >
            <Revealed text={command.name} />
          </MenuItem>
        ))}
      </Menu>
    ),
    servers: ports && ports.length > 0 && (
      <Servers session={session} ports={ports.map((row) => row.port)} close={close} />
    ),
  };
}

function Servers({
  session,
  ports,
  close,
}: {
  session: Session;
  ports: number[];
  close: () => void;
}) {
  const browse = useOpenAddress(session);
  const opening = useRef<AbortController | null>(null);
  const [failed, setFailed] = useState<number>();
  const [all, setAll] = useState(false);
  useEffect(() => () => opening.current?.abort(), []);
  async function open(port: number) {
    if (!browse) return;
    opening.current?.abort();
    const controller = new AbortController();
    opening.current = controller;
    setFailed(undefined);
    const opened = await browse(port, controller.signal);
    if (controller.signal.aborted) return;
    if (opened) close();
    else setFailed(port);
  }
  return (
    <>
      <SectionHeading level={3} className="px-2">
        Running servers
      </SectionHeading>
      {(all ? ports : ports.slice(0, 3)).map((port) => (
        <LineButton key={port} icon={<Server />} disabled={!browse} onClick={() => void open(port)}>
          localhost:{port}
        </LineButton>
      ))}
      {ports.length > 3 && (
        <LineButton icon={<ChevronDown />} aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? "Show less" : `${ports.length - 3} more`}
        </LineButton>
      )}
      {failed && ports.includes(failed) && (
        <p role="alert" className="px-2 text-small text-error">
          Could not open localhost:{failed}.
        </p>
      )}
    </>
  );
}
