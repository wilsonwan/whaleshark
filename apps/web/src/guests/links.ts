import {
  guestLoansFeature,
  guestsFeature,
  guestsOutsideFeature,
  type GuestAudience,
  type GuestLink,
  type GuestLinkLasts,
  type GuestLoan,
  type Guests,
  type MethodName,
  type Params,
  type Result,
} from "@whaleshark/protocol";
import type { DesktopServer, ServerState } from "../desktop";
import type { HubComputers } from "../hub";
import type { MachineSummary } from "../machines";
import { ownKept } from "../saved-settings";
import { splitId } from "../sessions";

/** The hub waits for a copy from another computer, and for the way in from outside. */
const makeTimeoutMs = 60_000;

/** A connected computer whose server knows guest links. */
export interface GuestComputer {
  machine: string;
  /** Undefined until its server told of it. */
  state?: Guests | undefined;
  /** Whether it lends its sessions to a hub, and takes lent ones as the hub. */
  lends: boolean;
  /** Whether it can let guests in from outside. */
  opensOutside: boolean;
}

/** What the open connections tell of guests, by the ids of the servers. */
export interface GuestPicture {
  computers: ReadonlyMap<string, GuestComputer>;
  /** The connected computers whose server knows no guest links. */
  old: ReadonlySet<string>;
  guests: readonly Guest[];
  /** The sessions that somebody watches now, by the ids that this app gives them. */
  watched: ReadonlySet<string>;
}

/** Someone who can look in, as the hub tells it, or a loan while the hub is not connected here. */
export interface Guest {
  id: string;
  name: string;
  /** The session as this app knows it, or undefined for one of a computer it has no connection to. */
  session: string | undefined;
  /** The id of the server whose session it is. */
  computer: string;
  until: number;
  openedAt: number | null;
  watching: number;
  problem?: string | undefined;
  link?: GuestLink;
  loan?: GuestLoan;
}

export interface Choices {
  name: string;
  scope: "all" | "new";
  lasts: GuestLinkLasts;
}

export type Made = { hub: string; id: string; address: string; name: string };
export type Answer<T> = { value: T } | { problem: string };

interface Followed extends GuestComputer {
  server: DesktopServer;
  connection?: number | undefined;
  isKnown: boolean;
}

const away = "It is not connected now. Connect to it, then try again.";
const lost = "The connection ended. Look at the list before you try again.";
const late = "There was no answer in time. Look at the list before you try again.";
const unreadable = "The answer could not be read. Update Whaleshark there.";

export interface GuestLinksOptions {
  hub: Pick<HubComputers, "choice">;
  machines: () => readonly MachineSummary[];
  onMachines: (listener: () => void) => () => void;
}

/** Follows the guest links of every computer that this app is connected to, and changes them. */
export function createGuestLinks({ hub, machines, onMachines }: GuestLinksOptions) {
  const followed = new Map<string, Followed>();
  const listeners = new Set<() => void>();
  let picture = draw();

  function usedHub() {
    return hub.choice.state().used;
  }

  function serverOf(machine: string) {
    return machines().find(({ id }) => id === machine)?.serverId;
  }

  function draw(): GuestPicture {
    const computers = new Map<string, GuestComputer>();
    const old = new Set<string>();
    for (const [machine, one] of followed) {
      const id = serverOf(machine);
      if (id === undefined || one.connection === undefined) continue;
      if (one.isKnown) computers.set(id, one);
      else if (!computers.has(id)) old.add(id);
    }
    const guests = guestsOf(computers);
    const watched = guests.flatMap(({ watching, session }) => (watching && session) || []);
    return { computers, old, guests, watched: new Set(watched) };
  }

  function guestsOf(computers: GuestPicture["computers"]): Guest[] {
    const used = usedHub();
    const key = (computer: string, session: string) => {
      const machine = computers.get(computer)?.machine;
      return machine === undefined ? undefined : `${machine}/${session}`;
    };
    const links = used === null ? undefined : computers.get(used)?.state?.links;
    const linked = (links ?? []).map((link): Guest => {
      const { id, name, until, openedAt, watching, problem, from } = link;
      const computer = from?.computer ?? used!;
      const session = key(computer, link.session);
      return { id, name, session, computer, until, openedAt, watching, problem, link };
    });
    const known = new Set(linked.map(({ link }) => link?.from?.loan));
    const lent = [...computers].flatMap(([computer, { state }]) =>
      (state?.loans ?? [])
        .filter(({ id, used: isUsed }) => isUsed && !known.has(id))
        .map((loan): Guest => {
          const { id, name, until, watching, problem } = loan;
          const session = key(computer, loan.session);
          return { id, name, session, computer, until, openedAt: null, watching, problem, loan };
        }),
    );
    return [...linked, ...lent];
  }

  function look() {
    picture = draw();
    for (const listener of listeners) listener();
  }

  async function ask<M extends `guests.${string}` & MethodName>(
    computer: string | null,
    method: M,
    params: Params<M>,
  ): Promise<Answer<Result<M>>> {
    const machine = computer === null ? undefined : picture.computers.get(computer)?.machine;
    const one = machine === undefined ? undefined : followed.get(machine);
    if (one?.connection === undefined) return { problem: away };
    const { connection, server } = one;
    const reply = await server.request(method, params, {
      connection,
      ...((method === "guests.make" || method === "guests.renew") && { timeoutMs: makeTimeoutMs }),
    });
    if (reply.outcome === "error") return { problem: reply.message };
    if (reply.outcome === "failure")
      return {
        problem: reply.reason === "timeout" ? late : reply.reason === "invalid" ? unreadable : lost,
      };
    return reply.connection === connection ? { value: reply.result } : { problem: lost };
  }

  /** Lends a session of another computer to the hub, or nothing for one of the hub itself. */
  async function lend(
    computer: string,
    params: Params<"guests.lend">,
  ): Promise<Answer<Params<"guests.make">["from"]>> {
    if (computer === usedHub()) return { value: undefined };
    const lent = await ask(computer, "guests.lend", params);
    return "value" in lent ? { value: { computer, loan: lent.value.loan.id } } : lent;
  }

  /** The end of a loan that no link came to use. */
  const giveUp = (from: Params<"guests.make">["from"]) => {
    if (from) void ask(from.computer, "guests.takeBack", { loan: from.loan });
  };

  function follow(machine: string, server: DesktopServer): () => void {
    const one: Followed = { machine, server, isKnown: false, lends: false, opensOutside: false };
    let isStateSeen = false;
    followed.set(machine, one);

    async function subscribe() {
      const { connection } = one;
      const outcome = await server.request("guests.subscribe", {});
      if (outcome.outcome !== "result" || outcome.connection !== connection) return;
      if (one.connection !== connection || one.state) return;
      one.state = outcome.result;
      look();
    }

    function onState(state: ServerState) {
      const next = state.state === "connected" ? state.connection : undefined;
      if (next === one.connection) return;
      const features = state.state === "connected" ? state.features : [];
      one.connection = next;
      one.state = undefined;
      one.isKnown = features.includes(guestsFeature);
      one.lends = features.includes(guestLoansFeature);
      one.opensOutside = features.includes(guestsOutsideFeature);
      if (one.isKnown) void subscribe();
      look();
    }

    const stops = [
      server.onStateChange((state) => {
        isStateSeen = true;
        onState(state);
      }),
      server.onEvent((event) => {
        if (event.kind === "invalid") {
          if (!one.isKnown) return;
          one.state = undefined;
          return void subscribe();
        }
        if (event.name !== "guests.changed" || event.connection !== one.connection) return;
        one.state = event.data;
        look();
      }),
    ];
    void server.getState().then((state) => {
      if (!isStateSeen) onState(state);
    });
    return () => {
      isStateSeen = true;
      for (const stop of stops) stop();
      if (followed.get(machine) === one) followed.delete(machine);
      look();
    };
  }

  const stops = [hub.choice.subscribe(look), onMachines(look)];

  return {
    follow,
    picture: () => picture,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    /** The id of the server whose session it is. */
    computerOf: (session: string) => {
      const whole = splitId(session);
      return whole && serverOf(whole.machine);
    },

    async make(session: string, { name, scope, lasts }: Choices): Promise<Answer<Made>> {
      const whole = splitId(session);
      const computer = whole && serverOf(whole.machine);
      if (!whole || computer === undefined) return { problem: away };
      const params = { session: whole.id, name, scope, lasts };
      const lent = await lend(computer, params);
      if ("problem" in lent) return lent;
      const hubId = usedHub();
      const made = await ask(hubId, "guests.make", {
        ...params,
        suggest: false,
        files: false,
        ...(lent.value && { from: lent.value }),
      });
      if ("problem" in made) {
        giveUp(lent.value);
        return made;
      }
      return { value: { hub: hubId!, id: made.value.link.id, address: made.value.address, name } };
    },

    /** A new link for the same guest, whose old one ends. */
    async renew({ link, computer, name }: Guest): Promise<Answer<Made>> {
      if (!link) return { problem: away };
      const { session, scope, lasts, from } = link;
      const lent = from
        ? await lend(computer, { session, name, scope, lasts, renews: from.loan })
        : { value: undefined };
      if ("problem" in lent) return lent;
      const hubId = usedHub();
      const made = await ask(hubId, "guests.renew", {
        link: link.id,
        ...(lent.value && { loan: lent.value.loan }),
      });
      if ("problem" in made) {
        giveUp(lent.value);
        return made;
      }
      return { value: { hub: hubId!, id: made.value.link.id, address: made.value.address, name } };
    },

    takeBack: ({ link, loan, computer }: Guest): Promise<Answer<object>> =>
      loan
        ? ask(computer, "guests.takeBack", { loan: loan.id })
        : ask(usedHub(), "guests.stop", { link: link!.id }),

    switchOn: (on: boolean) => ask(usedHub(), "guests.switch", { on, by: ownKept.app() }),

    /** Chooses whom the links are for, with the public name where a person agreed to it. */
    letIn: (to: GuestAudience, name?: string) =>
      ask(usedHub(), "guests.outside", {
        to,
        forget: false,
        by: ownKept.app(),
        ...(name !== undefined && { name }),
      }),

    signOut: () =>
      ask(usedHub(), "guests.outside", { to: "here", forget: true, by: ownKept.app() }),

    lookAgain: () => ask(usedHub(), "guests.lookAgain", {}),

    close() {
      for (const stop of stops) stop();
    },
  };
}

export type GuestLinks = ReturnType<typeof createGuestLinks>;
