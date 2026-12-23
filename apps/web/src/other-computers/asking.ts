import {
  accessCommitment,
  accessNumber,
  accessRandom,
  type AccessOpening,
  type ListedComputer,
} from "@whaleshark/protocol";
import type { DesktopMachines, JoinResult } from "../machines";
import type { AskedEvent, Link, Links } from "./links";

/** Why a computer could not be connected. */
export type Problem =
  | "unreachable"
  | "other-key"
  /** The device that answered is not connected to it. */
  | "not-connected"
  /** It was to let this device in, and did not. */
  | "not-let-in";

export interface ProblemAt {
  name: string;
  problem: Problem;
  /** What this computer's `ssh` says, for the person. */
  message?: string;
}

export type ConnectStep =
  | { step: "trying" | "connecting" }
  /** The number is there once another device answers the exchange. */
  | { step: "asking"; number?: string }
  | {
      step: "ended";
      end:
        | "connected"
        /** Nothing is left to ask for. The problems say why. */
        | "problems"
        | "refused"
        | "expired"
        /** The connections that carried the request are gone. */
        | "lost"
        | "not-connected"
        | "old-servers"
        /** This app has no key to ask with. */
        | "no-key";
    };

export type ConnectState = ConnectStep & {
  /** The computers that are not connected yet and are asked for. */
  waiting: readonly string[];
  connected: readonly string[];
  problems: readonly ProblemAt[];
};

export interface Connecting {
  state(this: void): ConnectState;
  subscribe(this: void, listener: () => void): () => void;
  /** Gives up asking, and lets the person sign in by hand to the one computer. */
  usePassword(): Promise<void>;
  close(this: void): void;
}

export interface AskingOptions {
  links: Links;
  desktop: Pick<DesktopMachines, "device" | "join">;
  joined: (machine: string, computer: ListedComputer) => void;
}

/**
 * Connects to computers of the list: with the keys this device has, and where those do not get in,
 * by asking the devices that are connected there.
 */
export function connectTo(
  computers: readonly ListedComputer[],
  { links, desktop, joined }: AskingOptions,
): Connecting {
  const listeners = new Set<() => void>();
  let state: ConnectState = {
    step: "trying",
    waiting: computers.map(({ name }) => name),
    connected: [],
    problems: [],
  };
  let left = [...computers];
  let isClosed = false;
  let request: ReturnType<typeof ask> | undefined;

  function show(step: ConnectStep, more: Partial<ConnectState> = {}) {
    if (isClosed) return;
    const { connected, problems } = { ...state, ...more };
    state = { ...step, waiting: left.map(({ name }) => name), connected, problems };
    for (const listener of listeners) listener();
  }

  async function join(among: readonly ListedComputer[], way: "try" | "let-in" | "password") {
    const results = await Promise.all(
      among.map(async (computer) => ({
        computer,
        result: (await desktop.join?.(computer, way)) ?? ({ state: "no-access" } as JoinResult),
      })),
    );
    const connected = [...state.connected];
    const problems = [...state.problems];
    for (const { computer, result } of results) {
      const { name } = computer;
      if (result.state === "joined") {
        connected.push(name);
        joined(result.id, computer);
      } else if (result.state === "no-access") {
        if (way === "try") continue;
        problems.push({ name, problem: "not-let-in" });
      } else if (result.state === "other-key") problems.push({ name, problem: "other-key" });
      else
        problems.push({
          name,
          problem: "unreachable",
          ...(result.message !== undefined && { message: result.message }),
        });
      left = left.filter((one) => one !== computer);
    }
    return { connected, problems };
  }

  function end(more: Partial<ConnectState>) {
    const { problems } = { ...state, ...more };
    show({ step: "ended", end: problems.length ? "problems" : "connected" }, more);
  }

  async function begin() {
    const more = await join(left, "try");
    if (isClosed) return;
    if (!left.length) return end(more);
    show({ step: "asking" }, more);
    const device = await desktop.device?.();
    if (isClosed) return;
    if (!device) return show({ step: "ended", end: "no-key" });
    request = ask(left, device);
  }

  function ask(asked: readonly ListedComputer[], device: { name: string; key: string }) {
    const opening: AccessOpening = {
      random: accessRandom(),
      ...device,
      computers: asked.map(({ id, hostKeys }) => ({ id, hostKeys })),
    };
    const carriers = new Map<Link, string | undefined>();
    let heardBeforeReply: { link: Link; event: AskedEvent }[] = [];
    const fullServers = new Set<Link>();
    let value: string | undefined;
    let isOver = false;
    const stops = [links.onChange(look), links.onAsked(hear)];

    function stop(except?: Link) {
      isOver = true;
      for (const one of stops) one();
      for (const [link, id] of carriers)
        if (id !== undefined && link !== except)
          void link.request("access.cancel", { request: id });
    }

    function look() {
      if (isOver) return;
      const open = links.all();
      for (const link of carriers.keys()) if (!open.includes(link)) carriers.delete(link);
      for (const link of open) if (!carriers.has(link)) void carry(link);
      if (carriers.size) return;
      stop();
      show({
        step: "ended",
        end: value !== undefined ? "lost" : links.hasOld() ? "old-servers" : "not-connected",
      });
    }

    async function carry(link: Link) {
      carriers.set(link, undefined);
      const commitment = await accessCommitment(opening);
      const made = await link.request("access.ask", {
        commitment,
        computers: asked.map(({ id }) => id),
      });
      if (!made) {
        if (!isOver && links.all().includes(link)) fullServers.add(link);
        return giveUpWhenRefused();
      }
      if (isOver) return void link.request("access.cancel", { request: made.request });
      carriers.set(link, made.request);
      if (value !== undefined) open(link, value);
      const waited = heardBeforeReply.filter((one) => one.link === link);
      heardBeforeReply = heardBeforeReply.filter((one) => one.link !== link);
      for (const { event } of waited) hear(link, event);
    }

    function giveUpWhenRefused() {
      if (isOver || [...carriers.keys()].some((link) => !fullServers.has(link))) return;
      stop();
      show({ step: "ended", end: "lost" });
    }

    function open(link: Link, chosen: string) {
      const id = carriers.get(link);
      if (id !== undefined)
        void link.request("access.open", { request: id, value: chosen, opening });
    }

    function hear(link: Link, event: AskedEvent) {
      if (isOver || !carriers.has(link)) return;
      const known = carriers.get(link);
      if (known === undefined) return void heardBeforeReply.push({ link, event });
      if (known !== event.data.request) return;
      if (event.name === "access.offered") {
        if (value !== undefined) return;
        value = event.data.value;
        void accessNumber(opening, value).then((number) => {
          if (isOver) return;
          show({ step: "asking", number });
          for (const carrier of carriers.keys()) open(carrier, value!);
        });
        return;
      }
      const { letIn, done, problems } = event.data;
      if (letIn === undefined) {
        carriers.delete(link);
        if (carriers.size) return;
        stop();
        return show({ step: "ended", end: "expired" });
      }
      stop(link);
      const isOther = (id: string) =>
        problems.some((problem) => problem.id === id && problem.reason === "other-key");
      const isFailed = (id: string) =>
        problems.some((problem) => problem.id === id && problem.reason === "failed");
      const named = asked
        .filter(({ id }) => !done.includes(id) && (letIn || isOther(id)))
        .map(({ id, name }): ProblemAt => ({
          name,
          problem: isOther(id) ? "other-key" : isFailed(id) ? "not-let-in" : "not-connected",
        }));
      if (!letIn)
        return show(
          { step: "ended", end: named.length ? "problems" : "refused" },
          { problems: [...state.problems, ...named] },
        );
      const opened = asked.filter(({ id }) => done.includes(id));
      left = opened;
      show({ step: "connecting" }, { problems: [...state.problems, ...named] });
      void join(opened, "let-in").then(end);
    }

    look();
    return { stop };
  }

  void begin();

  return {
    state: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async usePassword() {
      request?.stop();
      show({ step: "connecting" }, { problems: [] });
      end(await join(computers, "password"));
    },
    close() {
      if (isClosed) return;
      isClosed = true;
      request?.stop();
    },
  };
}
