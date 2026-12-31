import { type Params, type Result, webhookMethods } from "@whaleshark/protocol";
import type { RequestOutcome } from "../desktop";

type Method = keyof typeof webhookMethods;
export type Definition = Params<"webhooks.create">;
type Ask = <M extends Method>(method: M, params: Params<M>) => Promise<RequestOutcome<M>>;

export function webhookChanges() {
  const listeners = new Set<() => void>();
  let revision = 0;
  return {
    revision: () => revision,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    refresh() {
      revision++;
      for (const listener of listeners) listener();
    },
  };
}

export function serverWebhooks(ask: Ask, connection: () => number | undefined = () => undefined) {
  async function call<M extends Method>(method: M, params: Params<M>): Promise<Result<M>> {
    const answer = await ask(method, params);
    if (answer.outcome === "result") return answer.result;
    throw new Error(
      answer.outcome === "error"
        ? answer.message
        : "Could not reach the hub. Check the list before trying again.",
    );
  }
  const changes = webhookChanges();
  function shared<T>(read: () => Promise<T>) {
    let pending: { on: number | undefined; revision: number; result: Promise<T> } | undefined;
    return () => {
      const on = connection();
      const revision = changes.revision();
      if (pending && pending.on === on && pending.revision === revision) return pending.result;
      const result = read().finally(() => {
        if (pending?.result === result) pending = undefined;
      });
      pending = { on, revision, result };
      return result;
    };
  }
  return {
    parse: (value: Definition) => webhookMethods["webhooks.create"].params.safeParse(value),
    ...changes,
    status: shared(async (): Promise<Result<"webhooks.status">> => {
      const status = await call("webhooks.status", {});
      if (status.closed !== "Webhooks stopped because this device left Tailscale.") return status;
      return {
        on: false,
        outside: { to: "here", is: "off", signedIn: false, notes: [], text: status.closed },
      };
    }),
    set: (params: Params<"webhooks.set">) => call("webhooks.set", params),
    list: shared(() => call("webhooks.list", {})),
    create: (params: Definition) => call("webhooks.create", params),
    update: (params: Params<"webhooks.update">) => call("webhooks.update", params),
    remove: (id: string) => call("webhooks.delete", { id }),
    newSecret: (id: string) => call("webhooks.newSecret", { id }),
    deliveries: (id: string) => call("webhooks.deliveries", { id }),
    delivery: (id: string, delivery: string) => call("webhooks.delivery", { id, delivery }),
    preview: (params: Params<"webhooks.preview">) => call("webhooks.preview", params),
    again: (id: string, delivery: string) => call("webhooks.again", { id, delivery }),
  };
}
export type Webhooks = ReturnType<typeof serverWebhooks> & { sampleSignIn?: () => Promise<void> };
