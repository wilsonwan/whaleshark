import { errorCode } from "@whaleshark/protocol";
import type { Transfers } from "../connection.ts";
import { MethodError } from "../method-error.ts";
import type { Handlers } from "../methods.ts";
import { Phones, type PhonesOptions } from "./phones.ts";

type PhoneHandlers = Pick<
  Handlers,
  | "phones.subscribe"
  | "phones.pair"
  | "phones.answer"
  | "phones.cancel"
  | "phones.remove"
  | "phones.ask"
  | "phones.arrived"
  | "phones.introduce"
  | "phones.letIn"
>;

const otherHome =
  "This server does not use its account's own home folder, so it cannot let phones in.";

export function phoneHandlers(options: PhonesOptions | undefined): {
  handlers: PhoneHandlers;
  connected?: NonNullable<Handlers["phoneConnected"]>;
  disconnected(transfers: Transfers): void;
  stop(): void;
} {
  if (!options) return withoutPhones;
  const phones = new Phones(options);
  phones.start();
  return {
    connected: (id, cut) => phones.connected(id, cut),
    disconnected: (transfers) => phones.disconnected(transfers),
    stop: () => phones.stop(),
    handlers: {
      "phones.subscribe": (_params, call) => {
        const list = phones.list();
        call.subscribe(
          "phones",
          phones.follow((changed) => call.sendEvent("phones.changed", { phones: changed })),
        );
        return list;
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
      "phones.remove": (params) => phones.remove(params),
      "phones.ask": (params, call) => phones.ask(params, call),
      "phones.arrived": (params) => {
        phones.arrived(params);
        return {};
      },
      "phones.letIn": (params) => phones.letIn(params),
      "phones.introduce": (params, call) => {
        phones.introduce(params, call);
        return {};
      },
    },
  };
}

const refuse = () => {
  throw new MethodError(errorCode.notAllowed, otherHome);
};

const withoutPhones: ReturnType<typeof phoneHandlers> = {
  disconnected: () => {},
  stop: () => {},
  handlers: {
    "phones.subscribe": () => ({ phones: [] }),
    "phones.pair": () => ({ state: "unavailable", reason: "home", message: otherHome }),
    "phones.answer": refuse,
    "phones.cancel": () => ({}),
    "phones.remove": refuse,
    "phones.ask": () => ({ state: "used" }),
    "phones.arrived": () => ({}),
    "phones.letIn": () => ({ state: "failed", message: otherHome }),
    "phones.introduce": () => ({}),
  },
};
