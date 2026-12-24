import {
  accessCommitment,
  accessLifetimeMs,
  accessNumber,
  accessRandom,
  type AccessOpening,
  type AccessRequest,
  type HostKey,
} from "@whaleshark/protocol";
import { ownKept } from "../saved-settings";
import type { Link, Links } from "./links";

/** The most devices that show at once. Others wait until one of these is answered. */
export const maxCards = 3;
/**
 * The most requests this app takes part in within `accessLifetimeMs`. It bounds how often a
 * computer in between could try for a certain number.
 */
export const maxExchanges = 8;
const otherDeviceAgreesWithinMs = 1000;

/** A device that asks the person of this app to be let in. */
export interface AccessCard {
  id: string;
  name: string;
  number: string;
  /** The names of the computers this app can let it in at. */
  computers: readonly string[];
  step: "asked" | "letting-in" | "failed";
  /** Why a computer did not let it in, after the person said yes. */
  problems: readonly { name: string; message: string }[];
}

interface Heard {
  commitment: string;
  computers: readonly string[];
  carriers: Map<Link, string>;
  opened?: AccessRequest["opened"];
  standing: Map<string, string>;
  offered: Set<Link>;
  own: string;
  card?: AccessCard & { covers: string[]; opening: AccessOpening };
  over: boolean;
  working: boolean;
  again: boolean;
}

export interface AnsweringOptions {
  links: Links;
  now?: () => number;
  /** Resolves after the time. */
  wait?: (ms: number) => Promise<void>;
}

const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((item, index) => item === b[index]);

const has = (keys: readonly HostKey[], key: HostKey) =>
  keys.some(({ type, encoded }) => type === key.type && encoded === key.encoded);

/** Lets devices in at the computers this app is connected to, once the person said so. */
export function createAnswering({
  links,
  now = () => Date.now(),
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}: AnsweringOptions) {
  const heard = new Map<string, Heard>();
  const listeners = new Set<() => void>();
  let begun: number[] = [];
  let cards: readonly AccessCard[] = [];

  function publish() {
    cards = [...heard.values()].flatMap(({ card }) => card ?? []).slice(0, maxCards);
    for (const listener of listeners) listener();
  }

  function mayBegin(): boolean {
    begun = begun.filter((at) => at > now() - accessLifetimeMs);
    if (begun.length >= maxExchanges) return false;
    begun.push(now());
    return true;
  }

  const linkTo = (id: string) => links.all().find(({ computer }) => computer?.id === id);

  function look() {
    const carried = new Map<string, Map<Link, AccessRequest>>();
    for (const link of links.all())
      for (const request of link.requests) {
        const by = carried.get(request.commitment) ?? new Map<Link, AccessRequest>();
        carried.set(request.commitment, by.set(link, request));
      }
    for (const [commitment, one] of heard) {
      if (carried.has(commitment) || one.card?.step === "letting-in" || one.card?.step === "failed")
        continue;
      heard.delete(commitment);
    }
    for (const [commitment, by] of carried) {
      const [first] = by.values();
      let one = heard.get(commitment);
      if (!one) {
        if (!first!.computers.some(linkTo) || !mayBegin()) continue;
        one = {
          commitment,
          computers: first!.computers,
          carriers: new Map(),
          standing: new Map(),
          offered: new Set(),
          own: accessRandom(),
          over: false,
          working: false,
          again: false,
        };
        heard.set(commitment, one);
      }
      one.carriers = new Map([...by].map(([link, { request }]) => [link, request]));
      one.opened ??= [...by.values()].find(({ opened }) => opened)?.opened;
      work(one);
    }
    publish();
  }

  function work(one: Heard) {
    if (one.over || one.card) return;
    if (one.working) {
      one.again = true;
      return;
    }
    one.working = true;
    void takePart(one).finally(() => {
      one.working = false;
      if (!one.again) return;
      one.again = false;
      work(one);
    });
  }

  const isGone = (one: Heard) => heard.get(one.commitment) !== one || one.over;

  async function agree(one: Heard, id: string): Promise<string | undefined> {
    const { commitment, own } = one;
    const agreed = await linkTo(id)?.request("access.agree", { commitment, value: own });
    if (agreed) one.standing.set(id, agreed.value);
    return agreed?.value;
  }

  async function takePart(one: Heard): Promise<void> {
    const missing = one.computers.filter((id) => linkTo(id) && !one.standing.has(id)).sort();
    const [first, ...others] = missing;
    if (first !== undefined) {
      const value = await agree(one, first);
      if (value !== undefined && value !== one.own && others.length)
        await wait(otherDeviceAgreesWithinMs);
      await Promise.all(others.map((id) => agree(one, id)));
      if (isGone(one)) return;
    }
    if (one.opened) return check(one, one.opened);
    const [value] = one.standing.values();
    if (value === undefined) return;
    for (const [link, request] of one.carriers) {
      if (one.offered.has(link)) continue;
      one.offered.add(link);
      void link.request("access.offer", { request, value });
    }
  }

  async function check(one: Heard, { value, opening }: NonNullable<AccessRequest["opened"]>) {
    const asked = opening.computers.map(({ id }) => id);
    const isTrue =
      (await accessCommitment(opening)) === one.commitment && sameList(asked, one.computers);
    if (!isTrue) {
      one.over = true;
      return;
    }
    const agreed = opening.computers.filter(({ id }) => one.standing.get(id) === value);
    const covers: string[] = [];
    const others: string[] = [];
    for (const { id, hostKeys } of agreed) {
      const own = linkTo(id)?.computer?.hostKeys;
      if (!own) continue;
      (hostKeys.every((key) => has(own, key)) ? covers : others).push(id);
    }
    const number = await accessNumber(opening, value);
    if (isGone(one)) return;
    if (!covers.length) {
      if (!others.length) return;
      one.over = true;
      return answerAll(one, {
        letIn: false,
        done: [],
        problems: others.map((id) => ({ id, reason: "other-key" })),
      });
    }
    one.card = {
      id: one.commitment,
      name: opening.name,
      number,
      computers: covers.map((id) => linkTo(id)?.computer?.name ?? ""),
      step: "asked",
      problems: [],
      covers,
      opening,
    };
    publish();
  }

  async function answerAll(
    one: Heard,
    outcome: {
      letIn: boolean;
      done: string[];
      problems: { id: string; reason: string }[];
    },
  ) {
    await Promise.all(
      [...one.carriers].map(([link, request]) =>
        link.request("access.answer", { request, ...outcome }),
      ),
    );
  }

  async function letIn(one: Heard, card: NonNullable<Heard["card"]>) {
    const { key, name } = card.opening;
    const answers = await Promise.all(
      card.covers.map(async (id, index) => {
        const result = await linkTo(id)?.request("phones.letIn", {
          key,
          name,
          by: ownKept.app(),
        });
        return {
          id,
          name: card.computers[index]!,
          isDone: result?.state === "let-in",
          message: result?.state === "failed" ? result.message : "It is not connected now.",
        };
      }),
    );
    const failed = answers.filter(({ isDone }) => !isDone);
    const done = answers.filter(({ isDone }) => isDone).map(({ id }) => id);
    await answerAll(one, {
      letIn: true,
      done,
      problems: one.computers
        .filter((id) => !done.includes(id))
        .map((id) => ({
          id,
          reason: failed.some((answer) => answer.id === id) ? "failed" : "not-connected",
        })),
    });
    if (failed.length)
      one.card = {
        ...card,
        step: "failed",
        problems: failed.map(({ name: computer, message }) => ({ name: computer, message })),
      };
    else finish(one);
    publish();
  }

  function finish(one: Heard) {
    one.over = true;
    one.card = undefined;
  }

  const stop = links.onChange(look);

  return {
    cards: () => cards,

    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    async answer(id: string, isLetIn: boolean): Promise<void> {
      const one = heard.get(id);
      const card = one?.card;
      if (!one || card?.step !== "asked") return;
      if (!isLetIn) {
        finish(one);
        publish();
        return answerAll(one, { letIn: false, done: [], problems: [] });
      }
      one.card = { ...card, step: "letting-in" };
      publish();
      return letIn(one, card);
    },

    /** Takes away a card that says what went wrong. */
    dismiss(id: string) {
      const one = heard.get(id);
      if (one?.card?.step !== "failed") return;
      finish(one);
      look();
    },

    close() {
      stop();
      heard.clear();
      publish();
    },
  };
}

export type Answering = ReturnType<typeof createAnswering>;
