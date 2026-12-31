import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  errorCode,
  webhookDeliveriesFeature,
  maxWebhookBodyBytes,
  maxWebhookKeptBytes,
  maxWebhooks,
  webhookSchema,
  webhookMethods,
  webhookIdSchema,
  type Webhook,
  type WebhookDelivery,
  type WebhookStatus,
} from "@whaleshark/protocol";
import { PatientDatabase, requireDurableWrite, storageFull } from "../full-disk.ts";
import { parseExactly } from "../hub/exact-json.ts";
import { Secrets } from "../mcp/secrets.ts";
import { MethodError } from "../method-error.ts";
import type { Call, Handlers, ServerParts } from "../methods.ts";
import { newId } from "../schedules/store.ts";
import { inTransaction } from "../session-store.ts";
import { activeSender } from "../sessions.ts";
import { beginSignature, evaluate, prompt, verify } from "./input.ts";
import { Runs, type RunOptions } from "./runs.ts";
import type { Delivery, WebhookWay, WebhookWayOptions } from "./way/index.ts";
import { Store, type Receipt } from "./store.ts";

export type ReceiverOptions = Pick<
  WebhookWayOptions,
  "store" | "receive" | "isHub" | "waiting" | "changed"
>;

interface Options extends RunOptions, Pick<ServerParts, "dataDir" | "uid" | "directory"> {
  isHub: () => boolean;
  checkFolder: (project: string) => Promise<unknown>;
  connect: (options: ReceiverOptions) => WebhookWay;
  openChanged?: (open: boolean) => void;
}
const hubOnly = "Only the hub receives webhooks.";
const conflict = () => new MethodError(errorCode.conflict, "The webhook changed. Read it again.");

function extended(call: Call) {
  return call.features?.includes(webhookDeliveriesFeature) === true;
}
function requireExtension(call: Call) {
  if (!extended(call))
    throw new MethodError(errorCode.notAllowed, "Update the app to use webhook deliveries.");
}

export class Webhooks {
  #options: Options;
  #store: Store;
  #runs: Runs;
  #secrets: Secrets;
  #way: WebhookWay;
  #overflow = new WeakMap<object, ReturnType<typeof beginSignature>>();
  #waiting = false;
  #forgotten = false;
  #open = false;
  #revision = 0;
  #stopped = false;
  #timer?: NodeJS.Timeout;
  #unwatch?: () => void;
  #projects = new Set<string>();

  constructor(options: Options) {
    this.#options = options;
    this.#store = new Store(options.db);
    this.#way = options.connect({
      store: this.#store,
      receive: (delivery) => this.receive(delivery),
      isHub: options.isHub,
      waiting: () => this.#waiting,
      changed: () => this.#publish(),
    });
    this.#secrets = new Secrets(options.dataDir, options.uid, options.log, {
      root: ["webhooks", "secrets"],
      refusal: "Cannot use the private webhook secret file.",
    });
    this.#runs = new Runs(
      options,
      this.#store,
      (id) => (this.open() ? this.#enabled(id) : undefined),
      () => this.#publish(),
    );
    if (options.uid === undefined) return;
    this.#timer = setInterval(() => {
      try {
        this.#prune();
      } catch {
        options.log("Could not prune webhook deliveries.");
      }
    }, 3600_000).unref();
    if (options.db instanceof PatientDatabase)
      this.#unwatch = options.db.onSpaceChange(() => {
        if (this.#open) this.#publish();
      });
    this.#prune();
    this.#useHub();
    if (this.#store.next() || this.#store.deadline() !== undefined) this.#runs.wake();
  }
  async stop() {
    if (this.#stopped) return;
    this.#stopped = true;
    clearInterval(this.#timer);
    this.#unwatch?.();
    this.#way.stop();
    if (this.#open) {
      this.#open = false;
      this.#options.openChanged?.(false);
    }
    await this.#runs.stop();
  }
  open() {
    return this.#open && this.#options.isHub() && !this.#stopped;
  }
  hubChanged() {
    this.#useHub();
    if (!this.#revision) this.#publish();
  }
  #useHub() {
    const { on } = this.#store.setting();
    if (!this.#options.isHub() && on) this.#switchOff();
    this.#refresh(on);
  }
  forgetDevice() {
    if (!this.#store.setting().on) return;
    this.#forgotten = true;
    this.#switchOff();
    this.#refresh(true);
  }
  #switchOff() {
    inTransaction(this.#options.db, () => {
      this.#store.set({ on: false, to: "here" });
      this.#store.deferSignIn(false);
      this.#store.cancel();
    });
  }
  removed(project: string) {
    if (this.#projects.has(project)) this.#refresh();
  }
  #publish() {
    this.#options.directory.put({
      kind: "webhooks",
      id: "machine",
      data: { revision: ++this.#revision },
    });
  }
  #prune() {
    if (this.#store.prune(this.#options.now())) this.#publish();
  }
  #refresh(restart = false) {
    this.#store.removeForgotten();
    this.#runs.cancelMissing();
    const hooks = this.#store.list();
    this.#projects = new Set(hooks.map((h) => h.project));
    this.#secrets.retain(
      new Map(hooks.map((h) => [h.id, new Set(["hook-key"])])),
      (name) => webhookIdSchema.safeParse(name).success,
    );
    const setting = this.#store.setting();
    this.#waiting = hooks.some((h) => h.enabled);
    const active =
      this.#options.uid !== undefined && !this.#stopped && this.#options.isHub() && setting.on;
    const open = active && this.#waiting;
    const changed = open !== this.#open;
    this.#open = open;
    if (changed || restart) {
      if (open && this.#store.signInPending()) {
        this.#way.choose(setting.to);
        this.#store.deferSignIn(false);
      }
      if (active) void this.#way.start();
      else this.#way.stop();
      if (changed) this.#options.openChanged?.(open);
    }
    if (hooks.length || this.#revision || restart || changed) this.#publish();
  }
  #status(): WebhookStatus {
    if (!this.#options.isHub()) return { on: false, closed: hubOnly };
    const state = this.#way.state;
    if (this.#forgotten && state.outside && !state.closed)
      state.outside.text = "Webhooks stopped because this device left Tailscale.";
    if (state.on && this.#full()) return { ...state, on: false, closed: storageFull().message };
    return state;
  }
  #full() {
    const { db } = this.#options;
    return db instanceof PatientDatabase && db.isFull();
  }
  #person(params: object, write = true) {
    if (activeSender(params))
      throw new MethodError(errorCode.notAllowed, "Only a person can manage webhooks.");
    if (!this.#options.isHub() || this.#stopped)
      throw new MethodError(errorCode.notAllowed, hubOnly);
    if (write) requireDurableWrite(this.#options.db);
  }
  #public(h: Webhook, call: Call, origin = this.#origin()) {
    const { coalesce, ...base } = h;
    return {
      ...base,
      ...(extended(call) && coalesce && { coalesce }),
      address: h.enabled && origin ? origin + "/hook/" + h.id : null,
    };
  }
  #origin() {
    return this.#status().on ? this.#way.origin : null;
  }
  #enabled(id: string) {
    const hook = this.#store.find(id);
    return hook?.enabled ? hook : undefined;
  }
  #get(id: string) {
    const hook = this.#store.find(id);
    if (!hook) throw new MethodError(errorCode.notFound, "No such webhook.");
    return hook;
  }
  #secret(id: string) {
    const secret = randomBytes(32).toString("base64url");
    this.#secrets.set(id, "hook", "key", secret);
    return secret;
  }
  readonly handlers: Pick<Handlers, keyof typeof webhookMethods> = {
    "webhooks.status": () => this.#status(),
    "webhooks.set": (params) => {
      this.#person(params, params.on);
      if (params.on) {
        this.#way.choose(params.to, params.name);
        this.#store.deferSignIn(params.to !== "here" && !this.#waiting);
      } else this.#switchOff();
      this.#forgotten = false;
      this.#refresh(true);
      return this.#status();
    },
    "webhooks.list": (params, call) => {
      this.#person(params, false);
      const origin = this.#origin();
      return { webhooks: this.#store.list().map((h) => this.#public(h, call, origin)) };
    },
    "webhooks.create": async (params, call) => {
      this.#person(params);
      if ("coalesce" in params) requireExtension(call);
      const checked = webhookMethods["webhooks.create"].params.safeParse(params);
      if (!checked.success)
        throw new MethodError(errorCode.invalidParams, "Check the webhook settings.");
      const plan = checked.data;
      await this.#options.checkFolder(plan.project);
      this.#person(params);
      if (this.#store.list().length >= maxWebhooks)
        throw new MethodError(errorCode.limitReached, "There are already 20 webhooks.");
      const now = this.#options.now();
      const hook = {
        ...plan,
        id: newId(),
        createdAt: now,
        updatedAt: now,
        address: null,
        wrongSignatures: 0,
      };
      const secret = this.#secret(hook.id);
      try {
        this.#store.save(hook);
      } catch (error) {
        this.#secrets.remove(hook.id);
        throw error;
      }
      this.#refresh();
      return { webhook: this.#public(hook, call), secret };
    },
    "webhooks.update": async (params, call) => {
      if ("coalesce" in params) requireExtension(call);
      const disable = params.enabled === false && Object.keys(params).length === 3;
      this.#person(params, !disable);
      const { id, ifUpdatedAt, ...patch } = params;
      const previous = this.#get(id);
      if (previous.updatedAt !== ifUpdatedAt) throw conflict();
      const next = webhookSchema.safeParse({
        ...previous,
        ...patch,
        updatedAt: Math.max(this.#options.now(), ifUpdatedAt + 1),
      });
      if (!next.success)
        throw new MethodError(errorCode.invalidParams, "Check the webhook settings.");
      if (patch.project || patch.enabled === true)
        await this.#options.checkFolder(next.data.project);
      this.#person(params, !disable);
      const current = this.#get(id);
      if (current.updatedAt !== ifUpdatedAt) throw conflict();
      next.data.wrongSignatures = current.wrongSignatures;
      this.#store.save(next.data);
      this.#refresh();
      return { webhook: this.#public(next.data, call) };
    },
    "webhooks.newSecret": (params, call) => {
      this.#person(params);
      const hook = this.#get(params.id);
      const secret = this.#secret(hook.id);
      this.#publish();
      return { webhook: this.#public(hook, call), secret };
    },
    "webhooks.delete": (params) => {
      this.#person(params);
      this.#store.delete(this.#get(params.id).id);
      this.#refresh();
      return {};
    },
    "webhooks.deliveries": (params, call) => {
      this.#person(params, false);
      this.#prune();
      return { deliveries: this.#store.history(this.#get(params.id).id, extended(call)) };
    },
    "webhooks.delivery": (params, call) => {
      this.#person(params, false);
      requireExtension(call);
      this.#prune();
      const result = this.#store.detail(this.#get(params.id).id, params.delivery);
      if (!result)
        throw new MethodError(errorCode.notFound, "This delivery is no longer available.");
      return result;
    },
    "webhooks.preview": (params, call) => {
      this.#person(params, false);
      requireExtension(call);
      const hook = this.#get(params.id);
      const checked = webhookMethods["webhooks.preview"].params.safeParse(params);
      if (!checked.success)
        throw new MethodError(
          errorCode.invalidParams,
          "Check the event and use a body up to 256 KiB.",
        );
      const { body, event } = checked.data;
      let value: unknown;
      try {
        value = parseExactly(body);
      } catch {
        throw new MethodError(errorCode.invalidParams, "The body is not valid JSON.");
      }
      const { reason, group } = evaluate(hook, event, value);
      return {
        matches: reason === null,
        reason,
        group,
        prompt: reason ? null : prompt(hook.prompt, event, value, body),
      };
    },
    "webhooks.again": async (params) => {
      this.#person(params);
      this.#prune();
      const hook = this.#get(params.id);
      const saved = this.#store.kept(hook.id, params.delivery);
      if (!saved)
        throw new MethodError(errorCode.notFound, "The signed body is no longer available.");
      const { event, deliveryId } = saved.receipt;
      const result = this.#take(
        hook,
        saved.body,
        this.#options.now(),
        { event, deliveryId, old: false, invalid: false, headers: saved.headers },
        true,
      );
      return { delivery: "outcome" in result ? result : await this.#runs.wait(result) };
    },
  };

  async receive(input: Delivery): Promise<{ status: number }> {
    if (this.#stopped || !this.#options.isHub()) return { status: 503 };
    const began = performance.now();
    try {
      requireDurableWrite(this.#options.db);
      const hook = this.#store.find(input.hook);
      const secret = hook && this.#secrets.value(hook.id, "hook", "key");
      const part = input.overflow;
      const check =
        (part && this.#overflow.get(part.stream)) ?? beginSignature(input, hook?.sender, secret);
      if (check.hook !== input.hook || check.sender !== hook?.sender || check.secret !== secret)
        return { status: 413 };
      check.mac.update(input.body);
      check.bytes += input.body.length;
      if (part?.more) {
        const { stream } = part;
        if (!this.#overflow.has(stream)) {
          this.#overflow.set(stream, check);
          stream.addEventListener("abort", () => this.#overflow.delete(stream), { once: true });
        }
        return { status: 413 };
      }
      if (part && check.bytes <= maxWebhookBodyBytes) return { status: 413 };
      const signed = verify(check, input.at);
      if (!signed || !hook) {
        this.#store.wrong(input.hook);
        if (hook) this.#publish();
        await delay(Math.max(0, 10 - (performance.now() - began)));
        return { status: 401 };
      }
      const result = this.#take(hook, input.body, input.at, signed, false, check.bytes);
      if ("outcome" in result) {
        if (result.outcome === "too-large") return { status: 413 };
        if (result.outcome === "over-limit") return { status: 429 };
      }
      return { status: 202 };
    } catch {
      return { status: 503 };
    }
  }

  #take(
    hook: Webhook,
    body: Uint8Array,
    at: number,
    signed: Omit<NonNullable<ReturnType<typeof verify>>, "headers"> & {
      headers: Record<string, string> | null;
    },
    again: boolean,
    bytes = body.byteLength,
  ): Receipt | WebhookDelivery {
    const { event, deliveryId, old, invalid } = signed;
    const receipt = {
      id: newId(),
      at,
      deliveryId,
      event,
      bytes,
      kept: bytes <= maxWebhookKeptBytes,
    };
    const result = inTransaction(this.#options.db, () => {
      requireDurableWrite(this.#options.db);
      const decide = (): Receipt | WebhookDelivery => {
        if (bytes > maxWebhookBodyBytes) return { ...receipt, outcome: "too-large" };
        if (!this.open() || !hook.enabled) return { ...receipt, outcome: "off" };
        if (old) return { ...receipt, outcome: "too-old" };
        if (invalid)
          return { ...receipt, outcome: "failed", reason: "Missing or invalid delivery headers." };
        let raw: string;
        let value: unknown;
        try {
          raw = new TextDecoder("utf-8", { fatal: true }).decode(body);
          value = parseExactly(raw);
        } catch {
          return { ...receipt, outcome: "failed", reason: "The body is not valid JSON." };
        }
        if (!again && deliveryId && this.#store.seen(hook.id, deliveryId))
          return { ...receipt, outcome: "seen" };
        const { reason, key } = evaluate(hook, event, value);
        if (!again && reason) return { ...receipt, outcome: "filtered", reason };
        const group =
          !again && hook.coalesce && key !== null
            ? { value: key, due: at + hook.coalesce.seconds * 1000 }
            : undefined;
        const window = group && this.#store.window(hook, group.value, at);
        if (!window && this.#store.atLimit(hook, this.#options.now()))
          return { ...receipt, outcome: "over-limit" };
        if (group && window) group.due = Number(window.due);
        this.#store.queue(
          {
            hook: hook.id,
            version: hook.updatedAt,
            receipt,
            text: prompt(hook.prompt, event, value, raw),
          },
          group && { ...group, ...(window && { previous: String(window.id) }) },
        );
        if (group) return { ...receipt, outcome: "waiting", dueAt: group.due };
        return receipt;
      };
      const delivery = decide();
      this.#store.record(hook.id, delivery, body, signed.headers);
      return delivery;
    });
    this.#publish();
    if (!("outcome" in result) || result.outcome === "waiting") this.#runs.wake();
    return result;
  }
}
