import { androidAppName, errorCode } from "@whaleshark/protocol";
import type { Transfers } from "../connection.ts";
import { MethodError } from "../method-error.ts";
import type { Call, Handlers } from "../methods.ts";
import { PhonesByHand } from "./by-hand.ts";
import { Phones, type PhonesOptions } from "./phones.ts";

type PhoneHandlers = Pick<
  Handlers,
  | "phones.subscribe"
  | "phones.pair"
  | "phones.answer"
  | "phones.cancel"
  | "phones.remove"
  | "phones.signOutOthers"
  | "phones.ask"
  | "phones.arrived"
  | "phones.introduce"
  | "phones.letIn"
>;

const otherHome =
  "This server does not use its account's own home folder, so it cannot let phones in.";

export function phoneHandlers(options: PhonesOptions | undefined): {
  phones?: Phones;
  handlers: PhoneHandlers;
  connected?: NonNullable<Handlers["phoneConnected"]>;
  /** An app said hello on a connection. `phone` names the line it got in with, if there is one. */
  greeted(peer: Pick<Call, "transfers" | "app" | "phone">): void;
  disconnected(transfers: Transfers): void;
  stop(): void;
} {
  const byHand = new PhonesByHand();
  if (!options) return withoutPhones(byHand);
  const phones = new Phones(options);
  phones.start();
  return {
    phones,
    connected: (id, cut, withdraw) => phones.connected(id, cut, withdraw),
    greeted: (peer) => {
      if (peer.phone === undefined) greetedByHand(byHand, peer);
      else phones.greeted(peer.phone, peer.app);
    },
    disconnected: (transfers) => {
      byHand.disconnected(transfers);
      phones.disconnected(transfers);
    },
    stop: () => phones.stop(),
    handlers: {
      "phones.subscribe": (_params, call) => {
        let { phones: listed } = phones.list();
        const lists = () => ({
          phones: listed,
          byHand: byHand.list(),
          currentId: phones.currentId(call.phone, listed),
        });
        const tell = () => call.sendEvent("phones.changed", lists());
        const stopListed = phones.follow((changed) => {
          listed = changed;
          tell();
        });
        const stopByHand = byHand.follow(tell);
        call.subscribe("phones", () => {
          stopListed();
          stopByHand();
        });
        return lists();
      },
      "phones.pair": (params, call) => phones.pair(params, call),
      "phones.answer": (params, call) => {
        phones.answer(params, call);
        return {};
      },
      "phones.cancel": (params, call) => {
        phones.cancel(params, call);
        return {};
      },
      "phones.remove": (params, call) => phones.remove(params, call),
      "phones.signOutOthers": (_, call) => phones.signOutOthers(call),
      "phones.ask": (params, call) => phones.ask(params, call),
      "phones.arrived": (params) => {
        phones.arrived(params);
        return {};
      },
      "phones.letIn": (params) => phones.letIn(params),
      "phones.introduce": (params, call) => {
        if (call.phone === undefined) byHand.introduced(call.transfers, params);
        else phones.introduce(params, call);
        return {};
      },
    },
  };
}

function greetedByHand(
  byHand: PhonesByHand,
  { app, transfers }: Pick<Call, "transfers" | "app">,
): void {
  if (app === androidAppName) byHand.connected(transfers);
}

const refuse = () => {
  throw new MethodError(errorCode.notAllowed, otherHome);
};

const withoutPhones = (byHand: PhonesByHand): ReturnType<typeof phoneHandlers> => ({
  greeted: (peer) => greetedByHand(byHand, peer),
  disconnected: (transfers) => byHand.disconnected(transfers),
  stop: () => {},
  handlers: {
    "phones.subscribe": (_params, call) => {
      const lists = () => ({ phones: [], byHand: byHand.list(), currentId: null });
      call.subscribe(
        "phones",
        byHand.follow(() => call.sendEvent("phones.changed", lists())),
      );
      return lists();
    },
    "phones.pair": () => ({ state: "unavailable", reason: "home", message: otherHome }),
    "phones.answer": refuse,
    "phones.cancel": () => ({}),
    "phones.remove": refuse,
    "phones.signOutOthers": refuse,
    "phones.ask": () => ({ state: "used" }),
    "phones.arrived": () => ({}),
    "phones.letIn": () => ({ state: "failed", message: otherHome }),
    "phones.introduce": (params, call) => {
      byHand.introduced(call.transfers, params);
      return {};
    },
  },
});
