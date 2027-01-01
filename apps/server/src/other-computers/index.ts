import type { BuiltInSsh } from "../phones/built-in-ssh.ts";
import { readLinuxRelease } from "../linux-systems.ts";
import { userInfo } from "node:os";
import type { ListedComputer } from "@whaleshark/protocol";
import type { Transfers } from "../connection.ts";
import type { Handlers } from "../methods.ts";
import { systemSsh, type Ssh, type SshServer } from "../phones/ssh.ts";
import type { SessionClock } from "../timeline.ts";
import { runsInWsl } from "../wsl.ts";
import { AccessRequests } from "./access.ts";
import { ComputerDescription } from "./description.ts";
import { OutsideAddresses } from "./outside-store.ts";

type OtherComputersHandlers = Pick<
  Handlers,
  | "computers.subscribe"
  | "computers.reached"
  | "computers.door"
  | "access.ask"
  | "access.open"
  | "access.cancel"
  | "access.subscribe"
  | "access.offer"
  | "access.answer"
  | "access.agree"
>;

export interface OtherComputersOptions {
  id: string;
  dataDir: string;
  clock: SessionClock;
  log: (line: string) => void;
  shown: () => { name: string; icon?: string | undefined };
  /** How this account's computer is reached. Without it the server says nothing about itself. */
  account?: { builtInSsh?: BuiltInSsh; ssh?: Ssh; user?: string } | undefined;
}

export function otherComputers(options: OtherComputersOptions): {
  handlers: OtherComputersHandlers;
  current(): ListedComputer | null;
  shownChanged(): void;
  /** This computer's own SSH server, at the port at which other devices know it. */
  sshServer(signal: AbortSignal): Promise<SshServer | "blocked" | undefined>;
  /** Where other devices can reach this computer now, best first. Empty when it is not known. */
  addresses(): Promise<ListedComputer["addresses"]>;
  /** Calls the listener when how other devices reach this computer may have changed. */
  onChanged(listener: () => void): void;
  disconnected(transfers: Transfers): void;
  stop(): void;
} {
  const { account, dataDir, clock, log } = options;
  const access = new AccessRequests(clock);
  const description =
    account &&
    new ComputerDescription({
      id: options.id,
      builtInSsh: account.builtInSsh,
      user: account.builtInSsh?.user ?? account.user ?? userInfo().username,
      shown: options.shown,
      ssh: account.ssh ?? systemSsh,
      outside: new OutsideAddresses(dataDir, log),
      inWindows: runsInWsl(),
      clock,
      log,
      osRelease: readLinuxRelease,
    });
  return {
    current: () => {
      description?.refresh();
      return description?.current ?? null;
    },
    shownChanged: () => description?.shownChanged(),
    sshServer: async (signal) => description?.sshServer(signal),
    async addresses() {
      if (!description) return [];
      description.refresh();
      await description.settled();
      return description.current?.addresses ?? [];
    },
    onChanged: (listener) => void description?.follow(listener),
    disconnected: (transfers) => access.disconnected(transfers),
    stop() {
      description?.stop();
      access.stop();
    },
    handlers: {
      "computers.subscribe": (_params, call) => {
        if (!description) return { computer: null };
        call.subscribe(
          "computers",
          description.follow((computer) => call.sendEvent("computers.changed", { computer })),
        );
        description.refresh();
        return { computer: description.current };
      },
      "computers.reached": (params) => {
        description?.reached(params);
        return {};
      },
      "computers.door": ({ door }) => {
        description?.door(door);
        return {};
      },
      "access.ask": (params, call) => access.ask(params, call),
      "access.open": (params, call) => {
        access.open(params, call);
        return {};
      },
      "access.cancel": (params, call) => {
        access.cancel(params, call);
        return {};
      },
      "access.subscribe": (_params, call) => access.subscribe(call),
      "access.offer": (params, call) => {
        access.offer(params, call);
        return {};
      },
      "access.answer": (params, call) => {
        access.answer(params, call);
        return {};
      },
      "access.agree": (params) => access.agree(params),
    },
  };
}
