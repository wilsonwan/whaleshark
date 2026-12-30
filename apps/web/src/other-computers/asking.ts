import {
  accessCommitment,
  accessLifetimeMs,
  accessNumber,
  accessRandom,
  type AccessOpening,
  type ListedComputer,
} from "@whaleshark/protocol";
import type { DesktopMachines, JoinWay } from "../machines";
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
  /**
   * A server says that this device was let in. Only the person can tell whether that came from the
   * device they pressed it on, so nothing is trusted before they compared the number here too.
   */
  | { step: "comparing"; number: string }
  | {
      step: "ended";
      end:
        | "connected"
        /** Nothing is left to ask for. The problems say why. */
        | "problems"
        | "refused"
        /** The person saw another number on the other device, or none. */
        | "not-same"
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
  remaining(this: void): readonly ListedComputer[];
  subscribe(this: void, listener: () => void): () => void;
  /** The person's answer while `comparing`. */
  compared(this: void, isSame: boolean): void;
  close(this: void): void;
}

export interface AskingOptions {
  links: Links;
  desktop: Pick<DesktopMachines, "device" | "join" | "cancelJoin">;
  savedMachine?: string;
  compareFirst?: boolean;
  joined: (machine: string, computer: ListedComputer) => void;
}

/**
 * Connects to computers of the list: at once to one that this device knows and gets in at, and to any
 * other by asking the devices that are connected there, so that the person compares a number on both first.
 */
export function connectTo(
  computers: readonly ListedComputer[],
  { links, desktop, joined, compareFirst, savedMachine }: AskingOptions,
): Connecting {
  const listeners = new Set<() => void>();
  let state: ConnectState = {
    step: "trying",
    waiting: computers.map(({ name }) => name),
    connected: [],
    problems: [],
  };
  const pending = new Map<string, string>();
  const connectedIds = new Set<string>();
  let left = [...computers];
  let isClosed = false;
  let request: ReturnType<typeof ask> | undefined;

  function show(step: ConnectStep, more: Partial<ConnectState> = {}) {
    if (isClosed) return;
    const { connected, problems } = { ...state, ...more };
    state = { ...step, waiting: left.map(({ name }) => name), connected, problems };
    for (const listener of listeners) listener();
  }

  async function join(among: readonly ListedComputer[], way: JoinWay) {
    const results = await Promise.all(
      among.map(async (computer) => {
        const attempt = crypto.randomUUID();
        pending.set(attempt, savedMachine ?? computer.id);
        try {
          const options: [string?, string?] =
            savedMachine !== undefined
              ? [attempt, savedMachine]
              : desktop.cancelJoin
                ? [attempt]
                : [];
          const result = await desktop.join?.(computer, way, ...options);
          if (
            !result ||
            (savedMachine !== undefined && result.state === "joined" && result.id !== savedMachine)
          )
            return { computer, result: { state: "no-access" } as const };
          return { computer, result };
        } finally {
          pending.delete(attempt);
        }
      }),
    );
    if (isClosed) return {};
    const connected = [...state.connected];
    const problems = [...state.problems];
    for (const { computer, result } of results) {
      const { name } = computer;
      if (result.state === "joined") {
        connectedIds.add(computer.id);
        connected.push(name);
        joined(result.id, computer);
      } else if (result.state === "no-access" || result.state === "removed") {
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
    const more = savedMachine !== undefined || compareFirst ? {} : await join(left, "try");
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
    let value: string | undefined;
    let isOver = false;
    let compared: ((isSame: boolean) => void) | undefined;
    let stopComparing = () => {};
    const stops = [links.onChange(look), links.onAsked(hear)];

    const deadline = Date.now() + accessLifetimeMs;
    const askingTimer = setTimeout(expire, accessLifetimeMs);

    function hasEnded() {
      if (!isOver && Date.now() >= deadline) expire();
      return isOver;
    }

    function expire() {
      stop();
      show({ step: "ended", end: "expired" });
    }

    function stop(except?: Link) {
      stopComparing();
      if (isOver) return;
      clearTimeout(askingTimer);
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
      if (carriers.size) return;
      stop();
      show({
        step: "ended",
        end:
          open.length || value !== undefined
            ? "lost"
            : links.hasOld()
              ? "old-servers"
              : "not-connected",
      });
    }

    async function carry(link: Link) {
      carriers.set(link, undefined);
      const commitment = await accessCommitment(opening);
      if (hasEnded()) return;
      const made = await link.request("access.ask", {
        commitment,
        computers: asked.map(({ id }) => id),
      });
      if (!made) {
        carriers.delete(link);
        return look();
      }
      if (isOver) return void link.request("access.cancel", { request: made.request });
      carriers.set(link, made.request);
      if (value !== undefined) open(link, value);
      const waited = heardBeforeReply.filter((one) => one.link === link);
      heardBeforeReply = heardBeforeReply.filter((one) => one.link !== link);
      for (const { event } of waited) hear(link, event);
    }

    function open(link: Link, chosen: string) {
      const id = carriers.get(link);
      if (id !== undefined)
        void link.request("access.open", { request: id, value: chosen, opening });
    }

    function hear(link: Link, event: AskedEvent) {
      if (hasEnded() || !carriers.has(link)) return;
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
      const number = state.step === "asking" ? state.number : undefined;
      if (letIn && number === undefined) return;
      if (letIn === undefined) {
        carriers.delete(link);
        if (!carriers.size) expire();
        return;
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
      const more = { problems: [...state.problems, ...named] };
      if (!opened.length || number === undefined) return end(more);
      compare(link, (isSame) => {
        if (!isSame) return show({ step: "ended", end: "not-same" });
        show({ step: "connecting" });
        void join(opened, "let-in").then(end);
      });
      show({ step: "comparing", number }, more);
    }

    function compare(link: Link, then: (isSame: boolean) => void) {
      const giveUp = (end: "expired" | "lost") => {
        stopComparing();
        show({ step: "ended", end });
      };
      const timer = setTimeout(() => giveUp("expired"), accessLifetimeMs);
      const stopLinks = links.onChange(() => {
        if (!links.all().includes(link)) giveUp("lost");
      });
      stopComparing = () => {
        compared = undefined;
        clearTimeout(timer);
        stopLinks();
      };
      compared = (isSame) => {
        stopComparing();
        then(isSame);
      };
    }

    for (const link of links.all()) void carry(link);
    look();
    return { stop, compared: (isSame: boolean) => compared?.(isSame) };
  }

  void begin();

  return {
    state: () => state,
    remaining: () => computers.filter(({ id }) => !connectedIds.has(id)),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    compared: (isSame) => request?.compared(isSame),
    close() {
      if (isClosed) return;
      isClosed = true;
      for (const [attempt, id] of pending) desktop.cancelJoin?.(id, attempt);
      request?.stop();
    },
  };
}
